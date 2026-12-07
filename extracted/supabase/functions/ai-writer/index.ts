import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY');
const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

// In-memory rate limiter: { userId: { count, resetAt } }
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX = 30;      // requests per window
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function checkRateLimit(userId: string): { ok: boolean; retryAfter?: number } {
  const now = Date.now();
  const entry = rateLimitMap.get(userId);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(userId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { ok: true };
  }
  if (entry.count >= RATE_LIMIT_MAX) {
    return { ok: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count++;
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Single LLM helper. Provider: Google Gemini (free tier flash).      */
/* To swap providers, replace the call inside chat() and keep the     */
/* mode/action dispatch unchanged.                                    */
/* ------------------------------------------------------------------ */
async function chat(system: string, user: string, maxTokens: number, temperature: number): Promise<string> {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not configured on the server');
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: system + '\n\n---\n\n' + user }] }],
        generationConfig: {
          maxOutputTokens: maxTokens,
          temperature,
        },
      }),
    }
  );
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error?.message || 'Gemini request failed');
  }
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

/* System prompt shared by every mode. It forces the AI to write in the   */
/* author's real voice using only the supplied experience notes, never    */
/* invent stats, quotes, names or experiences, use the chosen language,   */
/* H2/H3 headings only (no H1), place the keyword naturally early and in  */
/* an H2, and flag any claim that needs fact-checking.                    */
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

/* ------------------------------------------------------------------ */
/* Action prompts                                                     */
/* ------------------------------------------------------------------ */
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

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    // --- Auth check: only logged-in admins may call ---
    const authHeader = req.headers.get('Authorization');
    let userId: string | null = null;
    if (authHeader && SUPABASE_URL && SUPABASE_SERVICE_KEY) {
      try {
        const sbAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
        const { data: { user }, error: authErr } = await sbAdmin.auth.getUser(authHeader.replace('Bearer ', ''));
        if (!authErr && user) {
          userId = user.id;
        }
      } catch {}
    }
    if (!userId) {
      return json({ error: 'Authentication required. Sign in as admin.' }, 401);
    }

    // --- Rate limiting ---
    const rl = checkRateLimit(userId);
    if (!rl.ok) {
      return json({ error: `Rate limit exceeded. Try again in ${rl.retryAfter || 60} seconds.` }, 429);
    }

    const b = await req.json();
    const { action, mode } = b;
    let act = action ?? mode;
    if (!act) return json({ error: "action (or mode) is required" }, 400);

    // Accepted modes. `seo_title` is kept as a working alias for `meta_title`.
    const ACCEPTED_MODES = [
      'full_draft','title','slug','excerpt','meta_title','meta_description',
      'alt_text','category','tags','faq','facts','improve','continue','internal_links'
    ];
    const normalized = act === 'seo_title' ? 'meta_title' : act;
    if (!ACCEPTED_MODES.includes(normalized)) {
      return json({
        error: `Unknown mode "${act}". Accepted modes: ${ACCEPTED_MODES.join(', ')}`,
        acceptedModes: ACCEPTED_MODES,
        received: act,
      }, 400);
    }
    act = normalized; // canonical name for prompts + response keys

    const prompt = promptFor(act, b);
    if (!prompt) return json({ error: "Invalid action" }, 400);

    let maxTokens = 1200, temperature = 0.5;
    if (act === 'full_draft') { maxTokens = 2500; temperature = 0.6; }
    else if (act === 'title' || act === 'slug' || act === 'category') { maxTokens = 400; temperature = 0.5; }
    else if (act === 'excerpt' || act === 'meta_title' || act === 'meta_description' || act === 'alt_text') { maxTokens = 250; temperature = 0.4; }
    else if (act === 'tags' || act === 'faq' || act === 'facts' || act === 'internal_links') { maxTokens = 900; temperature = 0.5; }
    else if (act === 'improve' || act === 'continue') { maxTokens = 1800; temperature = 0.5; }

    const text = await chat(SYSTEM_PROMPT, prompt, maxTokens, temperature);

    // Parse JSON for structured actions, raw text otherwise.
    const structured = ['title','slug','tags','faq','facts','internal_links'];
    if (structured.includes(act)) {
      let parsed: any[] = [];
      try { parsed = JSON.parse(text); } catch {
        const m = text.match(/\[[\s\S]*\]/);
        parsed = m ? JSON.parse(m[0]) : [];
      }
      if (!Array.isArray(parsed)) parsed = [];
      return json({ [act]: parsed });
    }

    if (act === 'full_draft') {
      let parsed = { title: '', content: text, facts: [], headings: [] };
      try { parsed = JSON.parse(text); } catch {
        const titleLine = text.match(/^#+\s+(.+)$/m);
        parsed = { title: titleLine ? titleLine[1].trim() : '', content: text, facts: [], headings: [] };
      }
      return json(parsed);
    }

    return json({ [act]: text.trim() });

  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI request failed';
    return json({ error: message }, 500);
  }
});