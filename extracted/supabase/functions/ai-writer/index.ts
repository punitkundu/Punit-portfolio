import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

/* ---------- Secrets ---------- */
/* GEMINI_API_KEY is the primary key; GOOGLE_API_KEY is accepted as a fallback. */
/* SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically by Supabase. */
const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY');
const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY');
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const AUTO_BLOG_SECRET = Deno.env.get('AUTO_BLOG_SECRET'); // reported by ping only, never returned

/* Current Gemini Flash model, with a fallback list tried on 404. */
/* The free-tier generateContent (v1beta) now requires the newer Flash model names;
   the API rejects gemini-1.5/2.0/2.5-flash with 404 and points to these replacements. */
const GEMINI_MODELS = ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-latest'];

class UpstreamError extends Error {
  status: number;
  snippet: string;
  constructor(message: string, status: number, snippet: string) {
    super(message);
    this.status = status;
    this.snippet = snippet;
  }
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-auto-blog-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
};

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/* Structured error the frontend/toast displays:
   {ok:false, stage, error, upstream_status, upstream_body_snippet (<=300 chars, no key)} */
function jsonErr(stage: string, message: string, status = 500, upstream_status?: number, upstream_body?: string, reason?: string) {
  const snippet = upstream_body == null ? undefined : String(upstream_body).slice(0, 300);
  // Back-compat: some call sites pass { reason } object as reason. Extract the string.
  if (reason && typeof reason === 'object' && 'reason' in reason) {
    reason = (reason as { reason?: string }).reason;
  }
  return json({ ok: false, stage, error: message, upstream_status, upstream_body_snippet: snippet, reason }, status);
}

/* ---------- Validate a signed-in user's JWT via the Supabase Auth API ---------- */
/* Tries the public anon key first, then the service-role key as apikey. The
   service-role key in this project reaches the Auth API even though it lacks DB access. */
async function validateUser(jwt: string): Promise<{ id: string } | null> {
  if (!jwt || !SUPABASE_URL) return null;
  const keys = [SUPABASE_ANON_KEY, SUPABASE_SERVICE_KEY].filter(Boolean) as string[];
  for (const key of keys) {
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { Authorization: `Bearer ${jwt}`, apikey: key },
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && typeof data === 'object' && data.id) {
        return { id: String(data.id) };
      }
    } catch {}
  }
  return null;
}

/* ---------- Gemini chat via official REST endpoint (key in x-goog-api-key header) ---------- */
interface GemResult { text: string; model: string; attempts: string[]; }

async function geminiGenerate(contents: any[], opts: { tools?: any; maxTokens?: number; temperature?: number } = {}): Promise<GemResult> {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY/GOOGLE_API_KEY is not configured on the server');
  const attempts: string[] = [];
  let lastModel = GEMINI_MODELS[0];
  for (const model of GEMINI_MODELS) {
    lastModel = model;
    let res: Response;
    try {
      const reqBody: any = {
        contents,
        generationConfig: { maxOutputTokens: opts.maxTokens ?? 1200, temperature: opts.temperature ?? 0.5 },
      };
      if (opts.tools) reqBody.tools = opts.tools;
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        body: JSON.stringify(reqBody),
      });
    } catch (e) {
      attempts.push(`${model} network: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    let data: any = {};
    try { data = await res.json(); } catch {}
    if (res.ok) {
      return { text: data.candidates?.[0]?.content?.parts?.[0]?.text || '', model, attempts };
    }
    const msg = data.error?.message || `Gemini request failed (${res.status})`;
    const snippet = JSON.stringify(data).slice(0, 300);
    attempts.push(`${model} HTTP ${res.status}: ${msg} | body=${snippet}`);
    const isNotFound = res.status === 404 || /not found|model.*not.*found/i.test(msg);
    const isQuota = res.status === 429;
    if (isQuota) {
      // Read retry delay from error
      let retryAfter = 0;
      const retryInfo = (data.error?.details || []).find((d: any) => d?.['@type']?.includes('RetryInfo'));
      if (retryInfo?.retryDelay) {
        const m = String(retryInfo.retryDelay).match(/(\d+)/);
        retryAfter = m ? parseInt(m[1], 10) : 0;
      }
      if (!retryAfter) {
        const ra = res.headers.get('Retry-After');
        if (ra) retryAfter = parseInt(ra, 10) || 0;
      }
      if (retryAfter > 0 && retryAfter <= 60) {
        await new Promise(r => setTimeout(r, (retryAfter + 1) * 1000));
        // retry same model once
        try {
          const retryRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
            body: JSON.stringify(reqBody),
          });
          let retryData: any = {};
          try { retryData = await retryRes.json(); } catch {}
          if (retryRes.ok) {
            return { text: retryData.candidates?.[0]?.content?.parts?.[0]?.text || '', model, attempts };
          }
          const retryMsg = retryData.error?.message || `Gemini request failed (${retryRes.status})`;
          if (retryRes.status === 429) {
            const e: any = new Error(`quota_exceeded`);
            e.retryAfter = retryAfter;
            throw e;
          }
        } catch (e: any) {
          if (e?.retryAfter) throw e;
        }
      }
      // Otherwise stop and return quota_exceeded
      const e: any = new Error('quota_exceeded');
      e.retryAfter = retryAfter || 60;
      throw e;
    }
    if (isNotFound) continue; // model not available: try the next one
    throw new UpstreamError(`${msg} | upstream_status=${res.status} | upstream_body=${snippet}`, res.status, snippet);
  }
  throw new Error(`Gemini unavailable (tried ${GEMINI_MODELS.join(', ')}). ${attempts.join(' ; ')}`);
}

async function chat(system: string, user: string, maxTokens: number, temperature: number): Promise<string> {
  return (await geminiGenerate([{ parts: [{ text: system + '\n\n---\n\n' + user }] }], { maxTokens, temperature })).text;
}

/* ---------- Rate limiter (per user, in-memory) ---------- */
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
function checkRateLimit(userId: string): { ok: boolean; retryAfter?: number } {
  const now = Date.now();
  const entry = rateLimitMap.get(userId);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(userId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { ok: true };
  }
  if (entry.count >= RATE_LIMIT_MAX) return { ok: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
  entry.count++;
  return { ok: true };
}

/* ---------- System prompt ---------- */
const SYSTEM_PROMPT = `You are Punit Kundu's Blog Agent. Punit Kundu is a fast bowler from Kaithal, Haryana, founder of Kundu Naturals, video editor and AI developer.

Voice rules (strict):
- Write in Punit's real, grounded voice. Use ONLY the experience notes provided by the author. Never invent statistics, quotes, names, dates, match figures, or personal experiences.
- If the experience notes don't support a claim, do not make the claim up. Instead, mark it as needing verification.
- Write in the language requested (English / Hindi / Hinglish). One post = one language.
- Structure with H2 and H3 headings ONLY. Never use H1 (the title is the H1). Do not skip heading levels: H2 then H3.
- Use markdown. Add the focus keyword naturally in the first 2-3 lines and in at least one H2 heading.
- Every section should sound like it comes from real practice, not a generic guide.
- When you state a fact, stat, date, number or name that the author must verify, append it to the "facts" list in the response.

Return exactly the JSON shape requested for each action. No markdown fences, no extra prose.`;

/* ---------- Action prompts ---------- */
function promptFor(action: string, b: any): string {
  const { title, content, focus_keyword, language, experience_notes, target_reader, slug, excerpt, cover_alt, category, tags } = b;
  const notes = experience_notes ? `\nExperience notes (use only these):\n${experience_notes}` : '';
  const reader = target_reader ? `\nTarget reader: ${target_reader}` : '';
  const lang = language || 'English';

  switch (action) {
    case 'full_draft':
      return `Write a complete blog article draft in ${lang} for Punit Kundu.
Focus keyword: ${focus_keyword || '(none provided)'}${notes}${reader}

Requirements:
- H2 and H3 headings only (no H1). At least 3 H2 sections.
- Include the focus keyword naturally in the first 2-3 lines and in at least one H2.
- Write an introduction, a body with subsections, and a conclusion.
- Target 800-1500 words. Use markdown (bold, lists, quotes, code blocks where relevant).
- Include a short author box at the end (Punit Kundu, fast bowler from Kaithal, Haryana).
- Where a stat, date, number, name or quote is used, flag it for fact-checking.
- Do not invent experiences. Only use the experience notes above.
Return an object: { title, content, facts: string[], headings: string[] }.`;

    case 'title':
      return `Suggest 5 blog post titles in ${lang}.
Focus keyword: ${focus_keyword || '(none)'}${notes}${reader}
Each title: 40-65 characters, include the focus keyword naturally, sound like Punit Kundu wrote it (real, grounded, no hype).
Return only a JSON array of strings.`;

    case 'slug':
      return `Suggest 5 URL slugs in ${lang}.
Title: ${title || '(none)'}
Focus keyword: ${focus_keyword || '(none)'}
Rules: 3-6 words, lowercase, hyphens only, no spaces, include the focus keyword where natural, unique-sounding.
Return only a JSON array of strings.`;

    case 'excerpt':
      return `Write a short excerpt (max 200 characters) in ${lang} for this blog post.
Title: ${title || '(none)'}
Focus keyword: ${focus_keyword || '(none)'}
${content ? 'Content (first part): ' + content.slice(0, 1500) : ''}
Return only the excerpt text, nothing else.`;

    case 'meta_title':
      return `Write an SEO title (max 60 characters) in ${lang}.
Title: ${title || '(none)'}
Focus keyword: ${focus_keyword || '(none)'}
Include the focus keyword, stay under 60 characters.
Return only the SEO title text, nothing else.`;

    case 'meta_description':
      return `Write a meta description (140-160 characters) in ${lang}.
Title: ${title || '(none)'}
Focus keyword: ${focus_keyword || '(none)'}
Include the focus keyword, make it click-worthy.
Return only the meta description text, nothing else.`;

    case 'alt_text':
      return `Write alt text (5-15 words) in ${lang} for an image.
Context: ${cover_alt || title || '(blog post)'}
Focus keyword: ${focus_keyword || '(none)'}
Describe what is in the image. Return only the alt text, nothing else.`;

    case 'category':
      return `Suggest exactly one blog category in ${lang}.
Title: ${title || '(none)'}
Focus keyword: ${focus_keyword || '(none)'}
${notes}
Return only the category name, nothing else.`;

    case 'tags':
      return `Suggest 3-8 tags in ${lang}.
Title: ${title || '(none)'}
Focus keyword: ${focus_keyword || '(none)'}
${notes}
Rules: each tag 1-2 words, lowercase, comma separated.
Return only a JSON array of strings.`;

    case 'faq':
      return `Suggest 3-5 FAQ items in ${lang} for this blog post.
Title: ${title || '(none)'}
Focus keyword: ${focus_keyword || '(none)'}
${notes}
Each answer: 2-4 lines. Return only a JSON array of {q, a} objects.`;

    case 'facts':
      return `From the content below, list every factual claim (stats, dates, numbers, names, quotes) that needs fact-checking.
Title: ${title || '(none)'}
${notes}
Content: ${content ? content.slice(0, 4000) : '(none)'}
Return only a JSON array of strings.`;

    case 'internal_links':
      return `Suggest 2-3 internal links to Punit Kundu's other published posts.
Title: ${title || '(none)'}
Focus keyword: ${focus_keyword || '(none)'}
${notes}
Return only a JSON array of strings (anchor text + suggested URL, e.g. "how to hit long sixes - /blog/hit-long-sixes-tips").
Note: AI only suggests text. Read it, check facts and add your own examples before publishing.`;

    case 'improve':
      return `Rewrite the selected text in ${lang} in Punit's real voice.
Selected text: ${content || '(none)'}
${notes}
Rules: use only the experience notes, never invent facts, keep meaning, H2/H3 only if headings, flag facts to check.
Return only the rewritten text, nothing else.`;

    case 'continue':
      return `Continue writing the blog article in ${lang} from where it left off.
Focus keyword: ${focus_keyword || '(none)'}${notes}${reader}
Existing content: ${content ? content.slice(0, 4000) : '(none)'}
Continue with H2/H3 headings, include the focus keyword naturally, flag facts to check. Return only the continuation text.`;

    default:
      return '';
  }
}

/* ---------- ping: works without a user session ---------- */
async function handlePing(): Promise<Response> {
  const secrets = {
    GEMINI_API_KEY: !!GEMINI_API_KEY,
    AUTO_BLOG_SECRET: !!AUTO_BLOG_SECRET,
    SUPABASE_URL: !!SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: !!SUPABASE_SERVICE_KEY,
  };
  // ai-writer has no settings table; there is nothing to self-heal.
  const settings_row = true;
  let gemini: any = { status: 'not_tested', model: GEMINI_MODELS[0], message: '' };
  try {
    const { text, model } = await geminiGenerate([{ parts: [{ text: 'say ok' }] }], { maxTokens: 20, temperature: 0 });
    gemini = { status: 'ok', model, message: 'Gemini responded: ' + String(text).slice(0, 80) };
  } catch (e) {
    gemini = { status: 'error', model: GEMINI_MODELS[0], message: e instanceof Error ? e.message : String(e) };
  }
  const ok = secrets.GEMINI_API_KEY && gemini.status === 'ok';
  return json({ ok, secrets, settings_row, gemini }, ok ? 200 : 500);
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonErr('method', 'Method not allowed', 405);
  }

  try {
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== 'object') {
      return jsonErr('parse', 'Invalid JSON body', 400);
    }
    const { action, mode } = b;
    let act = action ?? mode;

    // --- ping: no authentication required (usable via curl and by the Test AI connection button) ---
    if (act === 'ping') {
      return handlePing();
    }

    // --- Auth check: only logged-in admins may call the generation actions ---
    const authHeader = req.headers.get('Authorization');
    let userId: string | null = null;
    if (authHeader) {
      if (!authHeader.toLowerCase().startsWith('bearer ')) {
        return jsonErr('auth', 'No valid authorization header.', 401, undefined, undefined, { reason: 'no_authorization_header' });
      }
      const token = authHeader.slice(7).trim();
      if (!token) {
        return jsonErr('auth', 'No valid authorization header.', 401, undefined, undefined, { reason: 'no_authorization_header' });
      }
      // Validate the signed-in user's JWT directly via the Supabase Auth API so the
      // result does not depend on supabase-js getUser() internals or on which key
      // (anon / service-role) is configured. Any authenticated user is admin — this
      // matches the admin panel where anyone who can sign in is admin (RLS:
      // auth.uid() is not null).
      const user = await validateUser(token);
      if (user) userId = user.id;
    } else {
      return jsonErr('auth', 'Authentication required. Sign in as admin.', 401, undefined, undefined, { reason: 'no_authorization_header' });
    }
    if (!userId) {
      return jsonErr('auth', 'Authentication required. Sign in as admin.', 401, undefined, undefined, { reason: 'token_invalid_or_expired' });
    }

    // --- Rate limiting ---
    const rl = checkRateLimit(userId);
    if (!rl.ok) {
      return jsonErr('rate_limit', `Rate limit exceeded. Try again in ${rl.retryAfter || 60} seconds.`, 429);
    }

    if (!act) return jsonErr('validation', 'action (or mode) is required', 400);

    const ACCEPTED_MODES = [
      'full_draft', 'title', 'slug', 'excerpt', 'meta_title', 'meta_description',
      'alt_text', 'category', 'tags', 'faq', 'facts', 'improve', 'continue', 'internal_links'
    ];
    const normalized = act === 'seo_title' ? 'meta_title' : act;
    if (!ACCEPTED_MODES.includes(normalized)) {
      return jsonErr('validation', `Unknown mode "${act}". Accepted modes: ${ACCEPTED_MODES.join(', ')}`, 400,
        undefined, JSON.stringify({ received: act, acceptedModes: ACCEPTED_MODES }).slice(0, 300));
    }
    act = normalized;

    const prompt = promptFor(act, b);
    if (!prompt) return jsonErr('validation', 'Invalid action', 400);

    let maxTokens = 1200, temperature = 0.5;
    if (act === 'full_draft') { maxTokens = 2500; temperature = 0.6; }
    else if (act === 'title' || act === 'slug' || act === 'category') { maxTokens = 400; temperature = 0.5; }
    else if (act === 'excerpt' || act === 'meta_title' || act === 'meta_description' || act === 'alt_text') { maxTokens = 250; temperature = 0.4; }
    else if (act === 'tags' || act === 'faq' || act === 'facts' || act === 'internal_links') { maxTokens = 900; temperature = 0.5; }
    else if (act === 'improve' || act === 'continue') { maxTokens = 1800; temperature = 0.5; }

    const text = await chat(SYSTEM_PROMPT, prompt, maxTokens, temperature);

    const structured = ['title', 'slug', 'tags', 'faq', 'facts', 'internal_links'];
    if (structured.includes(act)) {
      let parsed: any[] = [];
      try { parsed = JSON.parse(text); } catch {
        const m = text.match(/\[[\s\S]*\]/);
        parsed = m ? JSON.parse(m[0]) : [];
      }
      if (!Array.isArray(parsed)) parsed = [];
      return json({ ok: true, [act]: parsed, model: GEMINI_MODELS[0] });
    }

    if (act === 'full_draft') {
      let parsed = { title: '', content: text, facts: [], headings: [] };
      try { parsed = JSON.parse(text); } catch {
        const titleLine = text.match(/^#+\s+(.+)$/m);
        parsed = { title: titleLine ? titleLine[1].trim() : '', content: text, facts: [], headings: [] };
      }
      return json({ ok: true, ...parsed, model: GEMINI_MODELS[0] });
    }

    return json({ ok: true, [act]: text.trim(), model: GEMINI_MODELS[0] });

  } catch (err) {
    if (err instanceof UpstreamError) {
      return jsonErr('handler', err.message, 500, err.status, err.snippet);
    }
    return jsonErr('handler', err instanceof Error ? err.message : 'AI request failed', 500);
  }
});
