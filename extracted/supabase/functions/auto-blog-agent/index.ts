import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

/* ---------- Secrets ---------- */
/* GEMINI_API_KEY is the primary key; GOOGLE_API_KEY is accepted as a fallback. */
/* SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically by Supabase at runtime. */
/* PEXELS_API_KEY / UNSPLASH_ACCESS_KEY are optional stock-image sources (graceful fallback if absent). */
/* AUTO_BLOG_SECRET is the scheduler header secret (reported by ping only, never returned). */
const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY');
const PEXELS_API_KEY = Deno.env.get('PEXELS_API_KEY');
const UNSPLASH_ACCESS_KEY = Deno.env.get('UNSPLASH_ACCESS_KEY');
const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY');
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const AUTO_BLOG_SECRET = Deno.env.get('AUTO_BLOG_SECRET');
const SB_SERVICE: any = createClient(SUPABASE_URL || '', SUPABASE_SERVICE_KEY || '');

/* Current Gemini Flash model, with a fallback list tried on 404. */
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

/* Structured error: {ok:false, stage, error, db_code, db_message, db_details, db_hint,
   upstream_status, upstream_body_snippet (<=300 chars, no key)} */
function jsonErr(stage: string, message: string, status = 500, upstream_status?: number, upstream_body?: string, dbErr?: any, reason?: string) {
  const snippet = upstream_body == null ? undefined : String(upstream_body).slice(0, 300);
  // Back-compat: some call sites pass { reason } as dbErr (6th arg). Promote it to reason.
  if (reason === undefined && dbErr && typeof dbErr === 'object' && 'reason' in dbErr) {
    reason = (dbErr as { reason?: string }).reason;
  }
  const body: any = { ok: false, stage, error: message, upstream_status, upstream_body_snippet: snippet, reason };
  if (dbErr) {
    body.db_code = dbErr.code;
    body.db_message = dbErr.message;
    body.db_details = dbErr.details;
    body.db_hint = dbErr.hint;
  }
  return json(body, status);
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

/* ---------- Gemini via official REST endpoint (key in x-goog-api-key header) ---------- */
interface GemResult { text: string; model: string; attempts: string[]; finishReason?: string; }

async function geminiGenerate(contents: any[], opts: { tools?: any; maxTokens?: number; temperature?: number } = {}): Promise<GemResult> {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY/GOOGLE_API_KEY is not configured on the server');
  const attempts: string[] = [];
  for (const model of GEMINI_MODELS) {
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
      return { text: data.candidates?.[0]?.content?.parts?.[0]?.text || '', model, attempts, finishReason: data.candidates?.[0]?.finishReason };
    }
    const msg = data.error?.message || `Gemini request failed (${res.status})`;
    const snippet = JSON.stringify(data).slice(0, 300);
    attempts.push(`${model} HTTP ${res.status}: ${msg} | body=${snippet}`);
    const isNotFound = res.status === 404 || /not found|model.*not.*found/i.test(msg);
    const isQuota = res.status === 429;
    const isBusy = res.status === 503 || res.status === 500;
    if (isQuota) { /* keep existing quota handling below by falling through */ }
    if (isBusy) {
      // retry same model: 4s then 10s
      for (const wait of [4000, 10000]) {
        await new Promise(r => setTimeout(r, wait));
        try {
          const retryRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY }, body: JSON.stringify(reqBody),
          });
          let retryData: any = {}; try { retryData = await retryRes.json(); } catch {}
          if (retryRes.ok) return { text: retryData.candidates?.[0]?.content?.parts?.[0]?.text || '', model, attempts, finishReason: retryData.candidates?.[0]?.finishReason };
          if (retryRes.status === 429) { /* fall to quota handling */ }
          if (!(retryRes.status === 503 || retryRes.status === 500)) { /* break to next model */ break; }
        } catch { break; }
      }
      continue; // next model
    }
    if (isQuota) {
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
        try {
          const retryRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
            body: JSON.stringify(reqBody),
          });
          let retryData: any = {};
          try { retryData = await retryRes.json(); } catch {}
          if (retryRes.ok) {
            return { text: retryData.candidates?.[0]?.content?.parts?.[0]?.text || '', model, attempts, finishReason: retryData.candidates?.[0]?.finishReason };
          }
          if (retryRes.status === 429) {
            const e: any = new Error('quota_exceeded');
            e.retryAfter = retryAfter;
            throw e;
          }
        } catch (e: any) {
          if (e?.retryAfter) throw e;
        }
      }
      const e: any = new Error('quota_exceeded');
      e.retryAfter = retryAfter || 60;
      throw e;
    }
    if (isNotFound) continue; // model not available: try the next one
    throw new UpstreamError(`${msg} | upstream_status=${res.status} | upstream_body=${snippet}`, res.status, snippet);
  }
  throw new Error(`Gemini unavailable (tried ${GEMINI_MODELS.join(', ')}). ${attempts.join(' ; ')}`);
}

async function geminiText(system: string, user: string, maxTokens: number, temperature: number): Promise<string> {
  return (await geminiGenerate([{ parts: [{ text: system + '\n\n---\n\n' + user }] }], { maxTokens, temperature })).text;
}

/* ---------- Research with Google Search grounding, with a no-grounding retry ---------- */
async function geminiResearch(topic: string, focusKeyword: string, language: string): Promise<{ answer: string; sources: any[]; model: string; grounding: boolean; noWebSources: boolean }> {
  const system = `You are a research assistant for Punit Kundu's blog. Punit is a fast bowler from Kaithal, Haryana, founder of Kundu Naturals (organic food), video editor and AI developer.

Research rules (STRICT):
- Use Google Search grounding to find CURRENT, REAL sources from the web.
- Only use authoritative sources: official sports bodies, universities, established journals, reputable publishers, government health sites.
- Never use social media, random blogs, or AI-generated content as the only source for a claim.
- If sources are weak or contradictory, say so explicitly.
- Never invent quotes, studies, statistics, links, or personal experiences.
- Write in the language: ${language}.
- Return EXACTLY this JSON shape, no markdown fences, no extra prose:
{
  "answer": "Summary of findings with claims backed by sources. Mention source titles/names inline where relevant.",
  "sources": [
    {"title": "Source title", "url": "https://actual-url.com", "publisher": "Publisher name"}
  ]
}`;

  const user = `Research topic: ${topic}\nFocus keyword: ${focusKeyword}\nLanguage: ${language}\nFind authoritative sources and facts for a blog post.`;

  // Try WITH grounding first (free tier may reject it).
  try {
    const { text, model } = await geminiGenerate(
      [{ parts: [{ text: system + '\n\n---\n\n' + user }] }],
      { tools: [{ googleSearchRetrieval: {} }], maxTokens: 2500, temperature: 0.4 },
    );
    let parsed: any = {};
    try { parsed = JSON.parse(text); } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) { try { parsed = JSON.parse(m[0]); } catch { parsed = {}; } }
    }
    return {
      answer: parsed.answer || text,
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      model,
      grounding: true,
      noWebSources: false,
    };
  } catch (groundingErr) {
    // Grounding errored (common on the free tier). Retry the SAME request WITHOUT grounding.
    const { text, model } = await geminiGenerate(
      [{ parts: [{ text: system + '\n\n---\n\n' + user }] }],
      { maxTokens: 2500, temperature: 0.4 },
    );
    let parsed: any = {};
    try { parsed = JSON.parse(text); } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) { try { parsed = JSON.parse(m[0]); } catch { parsed = {}; } }
    }
    return {
      answer: parsed.answer || text,
      sources: [],
      model,
      grounding: false,
      noWebSources: true, // forces draft + "needs review"
    };
  }
}

/* ---------- Generate cover image prompt ---------- */
function buildImagePrompt(topic: string): string {
  return `A clean, realistic, high-resolution blog cover image about: ${topic}. Photographic style, 16:9 aspect ratio, no text, no logos, no watermarks, no real people's faces, no copyrighted characters, no brands. Professional lighting, sharp focus, suitable as a blog header. 1200x630 composition.`;
}

/* ---------- Fetch cover image from Pexels ---------- */
async function pexelsSearch(query: string): Promise<{ url: string; photographer: string; source_url: string } | null> {
  if (!PEXELS_API_KEY) return null;
  try {
    const resp = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=5&orientation=landscape`, {
      headers: { Authorization: PEXELS_API_KEY },
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const photos = data.photos || [];
    if (!photos.length) return null;
    const p = photos[0];
    return { url: p.src?.large || p.src?.medium || '', photographer: p.photographer || 'Pexels photographer', source_url: p.url || '' };
  } catch { return null; }
}

/* ---------- Fetch cover image from Unsplash ---------- */
async function unsplashSearch(query: string): Promise<{ url: string; photographer: string; source_url: string } | null> {
  if (!UNSPLASH_ACCESS_KEY) return null;
  try {
    const resp = await fetch(`https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=5&orientation=landscape`, {
      headers: { Authorization: `Client-ID ${UNSPLASH_ACCESS_KEY}` },
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const results = data.results || [];
    if (!results.length) return null;
    const r = results[0];
    return { url: r.urls?.regular || r.urls?.small || '', photographer: r.user?.name || 'Unsplash photographer', source_url: r.links?.html || '' };
  } catch { return null; }
}

/* ---------- Validate image URL returns 200 with image content-type ---------- */
async function validateImageUrl(url: string): Promise<{ ok: boolean }> {
  try {
    const resp = await fetch(url, { method: 'HEAD' });
    if (!resp.ok) return { ok: false };
    const ct = resp.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return { ok: false };
    return { ok: true };
  } catch { return { ok: false }; }
}

/* ---------- Upload image to Supabase storage ---------- */
async function uploadToStorage(sb: any, fileBytes: Uint8Array, path: string, contentType: string): Promise<string | null> {
  const { error } = await sb.storage.from('portfolio').upload(path, fileBytes, { contentType, upsert: true });
  if (error) return null;
  const { data } = sb.storage.from('portfolio').getPublicUrl(path);
  return data?.publicUrl || null;
}

function slugify(t: string): string {
  return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

/* ---------- Default settings used when self-healing ---------- */
const DEFAULT_SETTINGS = {
  enabled: false,
  mode: 'draft',
  posts_per_week: 2,
  schedule_days: 'Mon,Wed,Fri',
  schedule_time: '09:00',
  timezone: 'Asia/Kolkata',
  max_posts_per_day: 1,
  ai_daily_cap: 10,
  about_blog: "I'm Punit Kundu, a fast bowler from Haryana, founder of Kundu Naturals and an AI developer. This blog shares practical, beginner-friendly ideas on cricket and fast bowling training, digital marketing with AI, organic food and AI tools. Posts are researched with AI assistance and checked by me.",
  default_category: 'crk',
  default_target_reader: 'Beginners and students',
  default_language: 'English',
  default_author: 'Punit Kundu',
  default_publish_time: '09:00',
};

/* ---------- Self-healing settings loader (returns full DB error on failure) ---------- */
async function loadSettings(_sb: any): Promise<{ settings: any | null; error: any | null }> {
  // Always read settings with the service-role client so RLS never blocks the read.
  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  let { data: settings, error } = await sb.from('auto_blog_settings').select('*').order('id', { ascending: true }).limit(1).maybeSingle();
  if (!error && settings) return { settings, error: null };
  const selectError = error;
  // Row missing or read failed: upsert id=1 as fallback, then read it back.
  try {
    const { data: upserted, error: upErr } = await sb.from('auto_blog_settings').upsert({ id: 1, ...DEFAULT_SETTINGS }, { onConflict: 'id' }).select().single();
    if (!upErr && upserted) return { settings: upserted, error: null };
    // retry read
    const { data: settings2, error: err2 } = await sb.from('auto_blog_settings').select('*').order('id', { ascending: true }).limit(1).maybeSingle();
    if (!err2 && settings2) return { settings: settings2, error: null };
    return { settings: null, error: upErr || err2 || selectError };
  } catch (e) {
    return { settings: null, error: e || selectError };
  }
}

/* ---------- Quality gate validation ---------- */
function validateQuality(post: any, settings: any, existingSlugs: string[]): { passed: boolean; score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  const wordCount = (post.content || '').trim().split(/\s+/).filter(Boolean).length;
  if (wordCount >= 800) score += 1; else reasons.push(`Article too short: ${wordCount} words (need 800+)`);

  const kw = (post.focus_keyword || '').trim().toLowerCase();
  const title = (post.title || '').trim();
  const st = (post.seo_title || '').trim() || title;
  const mdesc = (post.meta_description || '').trim();
  const slug = (post.slug || '');
  const body = post.content || '';
  const first = body.split(/\s+/).slice(0, 130).join(' ').toLowerCase();
  const h2s = (body.match(/^##\s+.+$/gm) || []);
  const h1s = (body.match(/^#\s+.+$/gm) || []);
  const imgs = (body.match(/!\[[^\]]*\]\([^)]*\)/g) || []);
  const imgsWithAlt = imgs.filter(i => /^!\[[^\]]+\]\(/.test(i)).length;
  const slugWords = slug.split('-').filter(Boolean).length;

  const checks: [boolean, string][] = [
    [kw && title.toLowerCase().includes(kw), 'Focus keyword in title'],
    [kw && slug.toLowerCase().includes(kw.replace(/\s+/g, '-')), 'Focus keyword in slug'],
    [kw && first.includes(kw), 'Focus keyword in first lines'],
    [kw && h2s.some(h => h.toLowerCase().includes(kw)), 'Focus keyword in H2'],
    [kw && mdesc.toLowerCase().includes(kw), 'Focus keyword in meta description'],
    [st.length > 0 && st.length <= 60, 'SEO title <= 60 chars'],
    [mdesc.length >= 140 && mdesc.length <= 160, 'Meta description 140-160 chars'],
    [/^[a-z0-9-]+$/.test(slug) && slug.length > 0 && slug.length <= 60 && slugWords >= 3 && slugWords <= 6 && !existingSlugs.includes(slug), 'Slug valid & unique'],
    [wordCount >= 800, 'At least 800 words'],
    [h1s.length === 0 && (h2s.length >= 3), 'H2/H3 only, no H1, 3+ H2s'],
    [!!post.cover_url && imgs.length === imgsWithAlt, 'Cover image present, all images have alt text'],
    [Array.isArray(post.internal_links) && post.internal_links.length >= 2, '2+ internal links'],
    [Array.isArray(post.faqs) && post.faqs.length >= 3, '3+ FAQs'],
    [Array.isArray(post.sources) && post.sources.length >= 2, '2+ sources'],
    [!/\[Add your/i.test(body) && !/\[placeholder/i.test(body) && !/placeholder/i.test(body), 'No placeholders'],
  ];

  for (const [pass, name] of checks) { if (pass) score += 1; else reasons.push(`Failed: ${name}`); }

  const domains = new Set((post.sources || []).map((s: any) => {
    try { return new URL(s.url).hostname; } catch { return ''; }
  }).filter(Boolean));
  if (domains.size < 2) reasons.push('Need sources from at least 2 different domains');

  const healthTerms = ['injury', 'injured', 'pain', 'treatment', 'dosage', 'medicine', 'doctor', 'physio', 'rehab'];
  const isHealthTopic = healthTerms.some(t => (title + ' ' + body + ' ' + (post.focus_keyword || '')).toLowerCase().includes(t));
  if (isHealthTopic && settings.mode === 'auto_publish') {
    reasons.push('Health/injury topic detected: forced to Mode A (draft for approval), cannot auto-publish');
  }

  return { passed: reasons.length === 0, score, reasons };
}

/* ---------- ping: works without a user session ---------- */
function decodeJwtRole(key: string | null): string | null {
  if (!key) return null;
  try {
    const parts = key.split('.');
    if (parts.length < 2) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload?.role === 'string' ? payload.role : null;
  } catch { return null; }
}

async function handlePing(req: Request): Promise<Response> {
  const serviceKeyRole = decodeJwtRole(SUPABASE_SERVICE_KEY);
  const secrets = {
    GEMINI_API_KEY: !!GEMINI_API_KEY,
    AUTO_BLOG_SECRET: !!AUTO_BLOG_SECRET,
    SUPABASE_URL: !!SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: !!SUPABASE_SERVICE_KEY,
  };
  const serviceKeyLength = SUPABASE_SERVICE_KEY ? SUPABASE_SERVICE_KEY.length : 0;

  let settings_row = false;
  let settings_dbg: any = null;
  try {
    const authHeader = req.headers.get('authorization');
    const sbForSettings = authHeader && SUPABASE_ANON_KEY
      ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { headers: { Authorization: authHeader } })
      : createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const { settings } = await loadSettings(sbForSettings);
    settings_row = !!settings;
  } catch (e) {
    settings_dbg = e instanceof Error ? e.message : String(e);
  }

  // Count topic_queue through the service-role client.
  let topicCount: number | null = null;
  let topicCountError: any = null;
  let topicStatusCounts: Record<string, number> = {};
  try {
    const { count, error } = await SB_SERVICE.from('topic_queue').select('*', { count: 'exact', head: true });
    if (error) { topicCountError = { code: error.code, message: error.message, details: error.details, hint: error.hint }; }
    else { topicCount = count ?? 0; }
    const { data: rows, error: e2 } = await SB_SERVICE.from('topic_queue').select('status');
    if (!e2 && Array.isArray(rows)) {
      for (const r of rows) { const k = String(r.status || 'null'); topicStatusCounts[k] = (topicStatusCounts[k] || 0) + 1; }
    }
  } catch (e) {
    topicCountError = { message: e instanceof Error ? e.message : String(e) };
  }

  let gemini: any = { status: 'not_tested', model: GEMINI_MODELS[0], message: '' };
  try {
    const p = geminiGenerate([{ parts: [{ text: 'say ok' }] }], { maxTokens: 20, temperature: 0 });
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000));
    const { text, model } = await Promise.race([p, timeout]) as any;
    gemini = { status: 'ok', model, message: 'Gemini responded: ' + String(text).slice(0, 80) };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    let reason = 'error';
    if (m === 'timeout') reason = 'timeout';
    else if (/503/.test(m)) reason = '503';
    else if (/429/.test(m)) reason = '429';
    gemini = { status: 'error', model: GEMINI_MODELS[0], reason, message: m };
  }
  const ok = secrets.GEMINI_API_KEY && gemini.status === 'ok';
  const roleWarning = serviceKeyRole === 'anon' ? 'SUPABASE_SERVICE_ROLE_KEY looks like the anon key (role=anon); topic queries will be blocked by RLS.' : null;
  return json({
    ok,
    secrets,
    service_key_length: serviceKeyLength,
    service_key_role: serviceKeyRole,
    service_key_warning: roleWarning,
    settings_row,
    settings_dbg,
    topic_count: topicCount,
    topic_status_counts: topicStatusCounts,
    topic_count_error: topicCountError,
    gemini,
  }, ok ? 200 : 500);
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
    const { action } = b;

    // --- ping: no authentication required ---
    if (action === 'ping') {
      return handlePing(req);
    }

    // ---------- Auth: admin (session) OR scheduler secret ----------
    const authHeader = req.headers.get('Authorization');
    const secretHeader = req.headers.get('x-auto-blog-secret');
    let userId: string | null = null;
    let isScheduler = false;

    // Scheduler secret path
    if (secretHeader) {
      if (!AUTO_BLOG_SECRET) {
        return jsonErr('auth', 'Scheduler secret not configured on server.', 500, undefined, undefined, { reason: 'bad_scheduler_secret' });
      }
      if (secretHeader !== AUTO_BLOG_SECRET) {
        return jsonErr('auth', 'Bad scheduler secret.', 401, undefined, undefined, { reason: 'bad_scheduler_secret' });
      }
      isScheduler = true;
      userId = 'scheduler';
    } else if (authHeader) {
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
      return jsonErr('auth', 'Authentication required. Sign in as admin or provide scheduler secret.', 401, undefined, undefined, { reason: 'no_authorization_header' });
    }
    if (!userId) {
      return jsonErr('auth', 'Authentication required. Sign in as admin or provide scheduler secret.', 401, undefined, undefined, { reason: 'token_invalid_or_expired' });
    }

    // ---------- DB client: use the signed-in user's JWT (anon key + Authorization header)
    // so RLS admin policies (auth.uid() is not null) grant read/write on the Auto Blog tables.
    // This works around the project's service-role key not having DB access. Falls back to the
    // service-role client for scheduler-triggered runs (no user token). ----------
    const sb = authHeader && SUPABASE_ANON_KEY
      ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { headers: { Authorization: authHeader } })
      : createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const { topic_id, force_run } = b;

    // ---------- Load settings (self-healing if missing) ----------
    const { settings, error: settingsErr } = await loadSettings(sb);
    if (!settings) {
      return jsonErr('settings', 'Auto blog settings not found and could not be self-healed. Run schema migration (seed-auto-blog-settings.sql).', 500, undefined, undefined, settingsErr);
    }
    if (!settings.enabled && !force_run && !isScheduler) {
      return jsonErr('disabled', 'Auto blog is disabled. Enable it in admin settings.', 400);
    }

    // ---------- Pick topic ----------
    // Topic queries ALWAYS use the service-role client (SB_SERVICE) so RLS never hides rows.
    const topicIsDue = (topic: any) => {
      if (!topic.schedule_date) return true;
      const publishTime = topic.schedule_time || settings.default_publish_time || settings.schedule_time || '09:00';
      const scheduledAt = Date.parse(`${topic.schedule_date}T${publishTime}:00+05:30`);
      return Number.isFinite(scheduledAt) && scheduledAt <= Date.now();
    };
    const isQueued = (t: any) => String(t?.status || '').toLowerCase() === 'queued';
    let topicRow: any = null;
    let topicQueryError: any = null;
    if (topic_id) {
      const { data, error } = await SB_SERVICE.from('topic_queue').select('*').eq('id', topic_id).maybeSingle();
      if (error) { topicQueryError = { code: error.code, message: error.message, details: error.details, hint: error.hint }; }
      topicRow = data;
      if (topicQueryError) {
        return jsonErr('topic_select', 'Topic query failed', 500, undefined, undefined, topicQueryError);
      }
      // any status except 'published' is selectable for an explicit run
      if (topicRow && String(topicRow.status || '').toLowerCase() === 'published') {
        return json({ ok: false, result: 'skipped', status: `Topic is already published (status: ${topicRow.status})` });
      }
      if (topicRow && !force_run && !isScheduler && !topicIsDue(topicRow)) {
        return json({ ok: true, result: 'skipped', status: `Topic is scheduled for ${topicRow.schedule_date} ${topicRow.schedule_time || settings.default_publish_time || '09:00'} IST` });
      }
    } else if (force_run || !isScheduler) {
      // manual run: oldest queued, ignore schedule/enabled
      const { data, error } = await SB_SERVICE.from('topic_queue').select('*').ilike('status', 'queued').order('id', { ascending: true }).limit(1);
      if (error) { topicQueryError = { code: error.code, message: error.message, details: error.details, hint: error.hint }; }
      if (topicQueryError) {
        return jsonErr('topic_select', 'Topic query failed', 500, undefined, undefined, topicQueryError);
      }
      topicRow = Array.isArray(data) && data.length ? data[0] : null;
    } else {
      // scheduled run: only due queued topics
      const { data, error } = await SB_SERVICE.from('topic_queue').select('*').ilike('status', 'queued').order('id', { ascending: true });
      if (error) { topicQueryError = { code: error.code, message: error.message, details: error.details, hint: error.hint }; }
      if (topicQueryError) {
        return jsonErr('topic_select', 'Topic query failed', 500, undefined, undefined, topicQueryError);
      }
      const queued = data || [];
      topicRow = queued.find(topicIsDue) || null;
    }

    if (!topicRow) {
      // precise message with counts per distinct status
      const { data: all, error: cntErr } = await SB_SERVICE.from('topic_queue').select('status');
      const counts: Record<string, number> = {};
      if (!cntErr && Array.isArray(all)) {
        for (const r of all) { const k = String(r.status || 'null'); counts[k] = (counts[k] || 0) + 1; }
      }
      const message = `No runnable queued topics in table "topic_queue". Counts by status: ${JSON.stringify(counts)}`;
      const payload: any = { ok: true, result: 'skipped', status: message, errors: null, counts, table: 'topic_queue' };
      if (cntErr) payload.count_error = { code: cntErr.code, message: cntErr.message, details: cntErr.details, hint: cntErr.hint };
      try { await SB_SERVICE.from('auto_blog_run_log').insert({ topic: message, result: 'skipped', status: 'skipped', errors: null, ai_calls: 0 }); } catch {}
      return json(payload);
    }

    const { topic, focus_keyword, language } = topicRow;
    const targetReader = topicRow.target_reader || settings.default_target_reader || 'Beginners and students';
    const aboutBlog = settings.about_blog || '';

    // ---------- Check duplicate title/slug against existing posts ----------
    const { data: existingPosts } = await sb.from('blog_posts').select('title, slug');
    const existingTitles = (existingPosts || []).map(p => p.title?.toLowerCase().trim()).filter(Boolean);
    const existingSlugs = (existingPosts || []).map(p => p.slug).filter(Boolean);

    // ---------- Research with sources (grounding, retry without grounding) ----------
    let aiCalls = 0;
    let research: { answer: string; sources: any[]; model: string; grounding: boolean; noWebSources: boolean };
    try {
      research = await geminiResearch(topic, focus_keyword, language);
      aiCalls += 1;
    } catch (e: any) {
      if (e?.message === 'quota_exceeded') {
        const retryAfter = e.retryAfter || 60;
        const msg = `Gemini free quota is exhausted. Try again after ${retryAfter}s. Check https://aistudio.google.com/rate-limit`;
        await sb.from('auto_blog_run_log').insert({ topic, result: 'failed', status: 'quota_exceeded', errors: msg, ai_calls: aiCalls });
        return json({ ok: false, stage: 'gemini', reason: 'quota_exceeded', model: GEMINI_MODELS[0], retry_after_seconds: retryAfter, message: msg }, 429);
      }
      await SB_SERVICE.from('topic_queue').update({ status: 'skipped', reason: `Research failed: ${e instanceof Error ? e.message : String(e)}`, last_checked_at: new Date().toISOString() }).eq('id', topicRow.id);
      await sb.from('auto_blog_run_log').insert({ topic, focus_keyword, result: 'failed', status: 'research_error', errors: e instanceof Error ? e.message : String(e), ai_calls: aiCalls });
      return jsonErr('research', e instanceof Error ? e.message : 'Research failed', 500);
    }

    // ---------- Generate ARTICLE as plain Markdown (separate call, no JSON) ----------
    const researchText = `RESEARCH FINDINGS:\n${research.answer}\n\nSOURCES:\n${JSON.stringify(research.sources, null, 2)}\n\n`;
    const healthTerms = ['injury','injured','pain','treatment','dosage','medicine','physio','rehab','health','fitness','diet'];
    const isHealthTopic = healthTerms.some(t => (topic + ' ' + focus_keyword).toLowerCase().includes(t));

    let article = '';
    const articleSystem = `You are Punit Kundu's Blog Agent. Write a complete blog article in ${language} as plain Markdown only. No JSON, no code fences, no frontmatter.

STRICT RULES:
- Blog brief: ${aboutBlog}
- Target reader: ${targetReader}
- Use ONLY facts from the RESEARCH FINDINGS. Never invent stats, quotes, names, dates, or experiences.
- Health/injury/diet topics: add "Talk to a doctor or physiotherapist before starting any new routine." and NEVER give treatment or dosage advice.
- H2 and H3 headings ONLY (no H1). At least 3 H2 sections.
- Focus keyword "${focus_keyword}" naturally in first 100 words and in one H2.
- 1000-1500 words. Short paragraphs, useful and specific, no filler.
- End with one short author line: Punit Kundu, fast bowler from Kaithal, Haryana.
- No first-person experience claims. No unsupported benefits.`;
    let artRes: any = await geminiGenerate([{ parts: [{ text: articleSystem + '\n\n---\n\n' + researchText + `\nFocus keyword: ${focus_keyword}\nTopic: ${topic}\nLanguage: ${language}\nTarget reader: ${targetReader}` }] }], { maxTokens: 8192, temperature: 0.5 });
    aiCalls += 1;
    article = String(artRes.text || '').trim();
    let finishReason = artRes.finishReason;
    let cont = 0;
    while (cont < 3 && (finishReason === 'MAX_TOKENS' || finishReason === 'max_tokens')) {
      const cRes: any = await geminiGenerate([{ parts: [{ text: articleSystem + '\n\n---\n\nContinue the article from the last sentence, output only the continuation in Markdown:\n\n' + article.slice(-500) }] }], { maxTokens: 8192, temperature: 0.5 });
      aiCalls += 1;
      article = article + '\n' + String(cRes.text || '').trim();
      finishReason = cRes.finishReason;
      cont += 1;
    }
    article = article.replace(/^```[a-z]*\n?/i, '').replace(/```\s*$/i, '').trim();

    // ---------- Generate structured fields (small JSON, no tools) ----------
    const fieldsText = await geminiText(
      `You are Punit Kundu's Blog Agent. Return ONLY a valid JSON object (no fences, no prose) with keys: title (40-65 chars), slug (3-6 words lowercase hyphens), excerpt (<=200 chars), seo_title (<=60 chars), meta_description (140-160 chars containing focus keyword), category, tags (array of 4-6 lowercase 1-2 word tags that really describe THIS article topic only), faqs (array of 3-5 {q,a}), facts (array of {claim,source_url}), internal_links (array), headings (string), experience_notes (string), target_reader (string). Focus keyword: ${focus_keyword}. Topic: ${topic}. Language: ${language}. Target reader: ${targetReader}.`,
      researchText + `\nArticle (first 1500 chars): ${article.slice(0, 1500)}`,
      2000, 0.4
    );
    aiCalls += 1;
    let fields: any = {};
    try { fields = JSON.parse(fieldsText.trim().replace(/^```[a-z]*\n?/i,'').replace(/```\s*$/i,'')); } catch {
      const m = fieldsText.match(/\{[\s\S]*\}/); if (m) { try { fields = JSON.parse(m[0]); } catch {} }
    }
    if (!fields || typeof fields !== 'object') fields = {};

    let draft: any = {
      title: fields.title || topic,
      slug: fields.slug || slugify(topic),
      excerpt: fields.excerpt || '',
      seo_title: fields.seo_title || '',
      meta_description: fields.meta_description || '',
      category: fields.category || (topicRow.category || settings.default_category),
      tags: Array.isArray(fields.tags) ? fields.tags : [],
      faqs: Array.isArray(fields.faqs) ? fields.faqs : [],
      facts: Array.isArray(fields.facts) ? fields.facts : [],
      internal_links: Array.isArray(fields.internal_links) ? fields.internal_links : [],
      headings: fields.headings || '',
      experience_notes: fields.experience_notes || '',
      target_reader: fields.target_reader || targetReader,
      content: article,
    };

    // ---------- Enrich draft with metadata ----------
    draft.focus_keyword = focus_keyword;
    draft.language = language;
    draft.topic = topic;
    draft.category = topicRow.category || settings.default_category || draft.category;
    draft.target_reader = targetReader;
    draft.sources = research.sources;
    draft.is_ai_generated = true;
    draft.sources_verified = false;
    draft.status = 'draft';
    draft.published = false;

    if (!draft.seo_title) {
      try { draft.seo_title = (await geminiText('', `Write SEO title (max 60 chars) for: ${draft.title}. Focus keyword: ${focus_keyword}. Return only the title.`, 100, 0.4)).trim(); aiCalls += 1; } catch {}
    }
    if (!draft.meta_description) {
      try { draft.meta_description = (await geminiText('', `Write meta description (140-160 chars) for: ${draft.title}. Focus keyword: ${focus_keyword}. Return only the description.`, 150, 0.4)).trim(); aiCalls += 1; } catch {}
    }
    if (!draft.excerpt) {
      try { draft.excerpt = (await geminiText('', `Write excerpt (max 200 chars) for: ${draft.title}.`, 100, 0.4)).trim(); aiCalls += 1; } catch {}
    }

    // ---------- Cover image ----------
    let coverUrl = topicRow.image_url || '';
    let coverAlt = topicRow.image_alt || '';
    let coverSource = topicRow.image_source === 'upload' ? 'upload' : 'url';
    let imageWarning = '';

    const imagePrompt = buildImagePrompt(topic);
    let stockImage: { url: string; photographer: string; source_url: string } | null = null;

    if (!coverUrl) {
      stockImage = await pexelsSearch(`${topic} ${focus_keyword}`);
      if (!stockImage) stockImage = await unsplashSearch(`${topic} ${focus_keyword}`);

      if (stockImage) {
        const validated = await validateImageUrl(stockImage.url);
        if (validated.ok) {
          try {
            const imgResp = await fetch(stockImage.url);
            if (!imgResp.ok) throw new Error('Image fetch failed');
            const imgBytes = await imgResp.arrayBuffer();
            const path = `auto-blog/${Date.now()}-${slugify(topic)}.webp`;
            coverUrl = await uploadToStorage(sb, new Uint8Array(imgBytes), path, 'image/webp');
            coverAlt = `Cover image for ${topic}`;
            coverSource = 'upload';
            if (!coverUrl) {
              coverUrl = stockImage.url;
              imageWarning = 'Could not upload to storage, using direct stock URL.';
            }
          } catch {
            coverUrl = stockImage.url;
            imageWarning = 'Storage upload failed, using direct stock URL.';
          }
        } else {
          imageWarning = 'Image URL validation failed.';
          coverUrl = stockImage.url;
        }
      } else {
        imageWarning = 'No stock image available (PEXELS_API_KEY or UNSPLASH_ACCESS_KEY not set).';
      }
    }

    draft.cover_url = coverUrl;
    draft.cover_alt = coverAlt || `Blog cover: ${topic}`;
    draft.cover_source = coverSource;

    // ---------- Quality gates ----------
    const quality = validateQuality(draft, settings, existingSlugs);

    const healthTerms2 = ['injury', 'injured', 'pain', 'treatment', 'dosage', 'medicine', 'physio', 'rehab'];
    const combinedText = (draft.title + ' ' + draft.content + ' ' + focus_keyword).toLowerCase();
    const isHealth = healthTerms2.some(t => combinedText.includes(t));
    const hasPlaceholders = /\[Add your real experience here\]/i.test(draft.content || '') || /placeholder/i.test(draft.content || '');

    let finalStatus = settings.mode;
    let publishNow = false;
    const failReasons: string[] = [...quality.reasons];

    if (research.noWebSources) {
      failReasons.push('No web sources (grounding unavailable on free tier): needs review');
    }
    if (isHealth || hasPlaceholders || research.noWebSources) {
      finalStatus = 'draft';
      publishNow = false;
      if (isHealth) failReasons.push('Health/injury topic: forced to draft for approval (safety rule)');
      if (hasPlaceholders) failReasons.push('Contains experience placeholder: draft only');
    } else if (settings.mode === 'auto_publish') {
      if (quality.passed && failReasons.length === 0) {
        publishNow = true;
        finalStatus = 'published';
      } else {
        finalStatus = 'draft';
        publishNow = false;
      }
    } else {
      finalStatus = 'draft';
      publishNow = false;
    }

    // ---------- Raw-model-text guard: never save bad output ----------
    const rawBad = (c: string) => {
      const t = String(c || '').trim();
      return t.startsWith('```') || t.startsWith('{') || t.includes('```json') || t.includes('"content":');
    };
    if (rawBad(draft.content)) {
      // try one repair: strip fences/json wrapper
      let repaired = String(draft.content || '').trim().replace(/^```[a-z]*\n?/i,'').replace(/```\s*$/i,'').trim();
      const i = repaired.indexOf('{'), j = repaired.lastIndexOf('}');
      if (i>=0 && j>i) {
        try { const o=JSON.parse(repaired.slice(i,j+1)); if (o && typeof o.content==='string') repaired=o.content; } catch {}
      }
      if (rawBad(repaired)) {
        await SB_SERVICE.from('topic_queue').update({ status: 'queued', reason: 'Generated content was raw model output; not saved', last_checked_at: new Date().toISOString() }).eq('id', topicRow.id);
        await sb.from('auto_blog_run_log').insert({ topic, focus_keyword, result: 'failed', status: 'parse_error', errors: 'Generated content was raw model output (started with ``` or {); post not created', ai_calls: aiCalls });
        return json({ ok: false, result: 'failed', status: 'parse_error', errors: 'Generated content was raw model output; post not created' }, 422);
      }
      draft.content = repaired;
    }
    // ensure health note
    if (isHealthTopic && !/talk to a doctor or physiotherapist/i.test(draft.content)) {
      draft.content = draft.content + '\n\n> Talk to a doctor or physiotherapist before starting any new routine.';
    }
    // ---------- Save to blog_posts ----------
    const now = new Date().toISOString();
    const slug = draft.slug || slugify(draft.title || focus_keyword);
    const obj = {
      title: draft.title || topic,
      slug,
      focus_keyword: draft.focus_keyword,
      seo_title: draft.seo_title || '',
      meta_description: draft.meta_description || '',
      excerpt: draft.excerpt || '',
      content: draft.content || '',
      category: draft.category || 'crk',
      tags: Array.isArray(draft.tags) ? draft.tags.join(',') : (draft.tags || ''),
      cover_url: draft.cover_url || '',
      cover_alt: draft.cover_alt || '',
      cover_source: draft.cover_source || 'url',
      experience_notes: draft.experience_notes || '',
      target_reader: draft.target_reader || '',
      language: draft.language,
      status: finalStatus,
      published: publishNow,
      published_at: publishNow ? now : null,
      updated_at: now,
      author_name: settings.default_author || 'Punit Kundu',
      read_minutes: Math.max(1, Math.round(((draft.content || '').split(/\s+/).filter(Boolean).length) / 200)),
      canonical_url: `/blog/${slug}`,
      noindex: false,
      sources: draft.sources || [],
      facts: draft.facts || [],
      facts_checked: false,
      internal_links: draft.internal_links || [],
      faqs: draft.faqs || [],
      headings: Array.isArray(draft.headings) ? draft.headings.join('\n') : (draft.headings || ''),
      manual_ticks: { readFull: false, expTrue: false, imagesOwn: false, factIndexes: [] },
      seo_score: quality.score,
      is_ai_generated: true,
      sources_verified: false,
      auto_run_id: null,
    };

    const { data: inserted, error: insertErr } = await sb.from('blog_posts').insert(obj).select().single();
    if (insertErr) {
      await SB_SERVICE.from('topic_queue').update({ status: 'skipped', reason: `DB insert failed: ${insertErr.message}`, last_checked_at: now }).eq('id', topicRow.id);
      await sb.from('auto_blog_run_log').insert({ topic, focus_keyword, result: 'failed', status: 'db_error', errors: insertErr.message, ai_calls: aiCalls });
      return jsonErr('db_insert', insertErr.message, 500, undefined, undefined, insertErr);
    }

    // Mark topic as used
    await SB_SERVICE.from('topic_queue').update({ status: 'used', used_at: now, used_for_post_id: inserted.id, last_checked_at: now }).eq('id', topicRow.id);

    // Insert run log
    const runResult = publishNow ? 'success' : (quality.passed ? 'success' : 'draft_saved');
    const { data: logData } = await sb.from('auto_blog_run_log').insert({
      topic, focus_keyword, result: runResult, status: finalStatus,
      errors: failReasons.length > 0 ? failReasons.join('; ') : null,
      post_id: inserted.id, post_slug: slug, ai_calls: aiCalls,
    }).select().single();

    await sb.from('blog_posts').update({ auto_run_id: logData?.id }).eq('id', inserted.id);

    return json({
      ok: true,
      result: runResult,
      status: finalStatus,
      post_id: inserted.id,
      post_slug: slug,
      title: inserted.title,
      seo_score: quality.score,
      quality_passed: quality.passed,
      fail_reasons: failReasons,
      sources: draft.sources,
      cover_url: draft.cover_url,
      image_warning: imageWarning,
      ai_calls,
      message: publishNow ? 'Auto-published!' : 'Saved as draft for review.',
      research: { grounding: research.grounding, noWebSources: research.noWebSources, model: research.model },
    }, 200);

  } catch (err) {
    if (err instanceof UpstreamError) {
      return jsonErr('handler', err.message, 500, err.status, err.snippet);
    }
    const dbErr = err && typeof err === 'object' ? err : {};
    return json({
      ok: false,
      stage: 'handler',
      error: err instanceof Error ? err.message : 'Auto blog agent failed',
      db_code: dbErr.code,
      db_message: dbErr.message,
      db_details: dbErr.details,
      db_hint: dbErr.hint,
    }, 500);
  }
});
