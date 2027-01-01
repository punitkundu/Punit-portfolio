// auto-blog-agent: researches a topic with real web sources, writes a full draft, picks a cover image
// and saves it in blog_posts as a DRAFT. Only the owner (admin login) or the scheduler secret may call it.
// Secrets: GEMINI_API_KEY (needed), AUTO_BLOG_SECRET (scheduler), PEXELS_API_KEY / UNSPLASH_ACCESS_KEY (cover image).
const OWNER = 'kundupunit927@gmail.com';
const URL_ = Deno.env.get('SUPABASE_URL') || '';
const SVC = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') || '';
const GEMINI_KEY = (Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '').trim();
const PEXELS_KEY = (Deno.env.get('PEXELS_API_KEY') || '').trim();
const UNSPLASH_KEY = (Deno.env.get('UNSPLASH_ACCESS_KEY') || '').trim();
const SECRET = (Deno.env.get('AUTO_BLOG_SECRET') || '').trim();
const GEMINI_MODELS = [...new Set([(Deno.env.get('GEMINI_MODEL') || '').trim(), 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'].filter(Boolean))];
const UA = 'Mozilla/5.0 (compatible; PunitBlogAgent/1.0)';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-auto-blog-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: Record<string, unknown>, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ---------- database through the REST API (service role) ---------- */
const H: Record<string, string> = { apikey: SVC, Authorization: `Bearer ${SVC}`, 'Content-Type': 'application/json' };
async function dbSelect(table: string, qs: string): Promise<any[]> {
  const r = await fetch(`${URL_}/rest/v1/${table}?${qs}`, { headers: H });
  const t = await r.text();
  if (!r.ok) throw new Error(`Database (${table}): ${t.slice(0, 200)}`);
  return JSON.parse(t);
}
async function dbInsert(table: string, row: Record<string, unknown>): Promise<{ data?: any; error?: string }> {
  const r = await fetch(`${URL_}/rest/v1/${table}`, { method: 'POST', headers: { ...H, Prefer: 'return=representation' }, body: JSON.stringify(row) });
  const t = await r.text();
  if (!r.ok) return { error: t.slice(0, 300) };
  const d = JSON.parse(t);
  return { data: Array.isArray(d) ? d[0] : d };
}
async function dbUpdate(table: string, id: string, patch: Record<string, unknown>) {
  await fetch(`${URL_}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', headers: H, body: JSON.stringify(patch) });
}

/* ---------- who is calling ---------- */
async function isOwner(authHeader: string | null): Promise<boolean> {
  if (!authHeader) return false;
  try {
    const r = await fetch(`${URL_}/auth/v1/user`, { headers: { Authorization: authHeader, apikey: ANON || SVC } });
    if (!r.ok) return false;
    const u = await r.json();
    return u?.email === OWNER;
  } catch { return false; }
}

/* ---------- Gemini ---------- */
type GOut = { text: string; model: string; chunks: Array<{ uri: string; title: string }> };
async function gemini(system: string, user: string, o: { max: number; temp: number; json?: boolean; search?: boolean }): Promise<GOut> {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY is not set. Add it in Supabase > Edge Functions > Secrets.');
  let lastErr = 'Gemini request failed';
  for (const model of GEMINI_MODELS) {
    const gen: Record<string, unknown> = { temperature: o.temp, maxOutputTokens: o.max + 2000 };
    if (o.json && !o.search) gen.responseMimeType = 'application/json';
    const body: Record<string, unknown> = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: gen };
    if (o.search) body.tools = [{ google_search: {} }];
    const call = () => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    let r = await call();
    if (r.status === 503) { await new Promise((res) => setTimeout(res, 5000)); r = await call(); } // busy: try once more
    const raw = await r.text();
    let d: any = {};
    try { d = JSON.parse(raw); } catch { /* not json */ }
    if (r.ok) {
      const cand = d.candidates?.[0];
      const text = (cand?.content?.parts || []).map((p: any) => p.text || '').join('').trim();
      const chunks = (cand?.groundingMetadata?.groundingChunks || []).map((c: any) => ({ uri: c.web?.uri || '', title: c.web?.title || '' })).filter((c: any) => c.uri);
      if (text) return { text, model, chunks };
      lastErr = `Gemini (${model}) returned an empty answer`;
      continue;
    }
    lastErr = `Gemini (${r.status}) ${model}: ${d?.error?.message || raw.slice(0, 200)}`;
    console.error(lastErr);
    if (r.status !== 429 && r.status !== 503 && !/model|not found|does not exist|deprecated|unsupported/i.test(lastErr)) break;
  }
  throw new Error(lastErr);
}
function parseJson(text: string): any {
  const clean = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(clean); } catch {
    const m = clean.match(/[\[{][\s\S]*[\]}]/);
    if (m) { try { return JSON.parse(m[0]); } catch { /* fall through */ } }
  }
  return null;
}

/* ---------- real sources: only links that really open (HTTP 200) ---------- */
type Source = { title: string; url: string; publisher: string };
async function resolveSources(chunks: Array<{ uri: string; title: string }>): Promise<Source[]> {
  const seen = new Set<string>(), out: Source[] = [];
  for (const c of chunks.slice(0, 12)) {
    try {
      const r = await fetch(c.uri, { redirect: 'follow', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
      const final = r.url, ok = r.status === 200;
      try { await r.body?.cancel(); } catch { /* ignore */ }
      if (!ok) continue;
      const host = new URL(final).hostname.replace(/^www\./, '');
      if (/vertexaisearch|googleapis|google\.com$/.test(host) || seen.has(final)) continue;
      seen.add(final);
      out.push({ title: (c.title || host).slice(0, 150), url: final, publisher: host });
    } catch { /* link did not open, skip it */ }
  }
  return out.slice(0, 6);
}

/* ---------- free backup sources (no key): used when Google Search is not available on the Gemini plan ---------- */
async function openSources(keyword: string): Promise<{ findings: string; sources: Source[] }> {
  const sources: Source[] = [], notes: string[] = [];
  const add = (title: string, url: string, publisher: string, text: string) => { sources.push({ title: title.slice(0, 150), url, publisher }); notes.push(`[${publisher}: ${title}]\n${text.slice(0, 1800)}`); };
  const terms = keyword.toLowerCase().split(/\s+/).filter((w) => w && !['for', 'the', 'a', 'an', 'to', 'of', 'in', 'how', 'best', 'top', 'tips', 'routine', 'guide'].includes(w));
  const queries = [...new Set([terms.join(' '), terms.slice(-2).join(' ')].filter(Boolean))];
  const get = async (url: string) => { try { const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }); return r.ok ? await r.json() : null; } catch { return null; } };
  for (const q of queries) {
    const d: any = await get(`https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=2&prop=extracts&exintro=1&explaintext=1&format=json`);
    const pages: any[] = Object.values(d?.query?.pages || {}).filter((p: any) => p.extract);
    for (const p of pages) add(p.title, `https://en.wikipedia.org/?curid=${p.pageid}`, 'Wikipedia', p.extract);
    if (pages.length) break;
  }
  for (const q of queries) {
    const d: any = await get(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(q)}&format=json&resultType=core&pageSize=4`);
    const list: any[] = (d?.resultList?.result || []).filter((x: any) => x.abstractText);
    for (const x of list) add(x.title, `https://europepmc.org/article/${x.source}/${x.id}`, x.journalInfo?.journal?.title || 'Europe PMC', String(x.abstractText).replace(/<[^>]+>/g, ''));
    if (list.length) break;
  }
  return { findings: notes.join('\n\n'), sources };
}

/* ---------- cover image (stock, with credit) ---------- */
type Stock = { url: string; photographer: string; page: string; site: string };
async function pexels(q: string): Promise<Stock | null> {
  if (!PEXELS_KEY) return null;
  try {
    const r = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&per_page=5&orientation=landscape`, { headers: { Authorization: PEXELS_KEY } });
    if (!r.ok) return null;
    const p = ((await r.json()).photos || [])[0];
    return p ? { url: p.src?.landscape || p.src?.large || '', photographer: p.photographer || 'Pexels photographer', page: p.url || '', site: 'Pexels' } : null;
  } catch { return null; }
}
async function unsplash(q: string): Promise<Stock | null> {
  if (!UNSPLASH_KEY) return null;
  try {
    const r = await fetch(`https://api.unsplash.com/search/photos?query=${encodeURIComponent(q)}&per_page=5&orientation=landscape`, { headers: { Authorization: `Client-ID ${UNSPLASH_KEY}` } });
    if (!r.ok) return null;
    const p = ((await r.json()).results || [])[0];
    return p ? { url: (p.urls?.raw ? p.urls.raw + '&w=1200&h=630&fit=crop&fm=jpg&q=75' : p.urls?.regular) || '', photographer: p.user?.name || 'Unsplash photographer', page: p.links?.html || '', site: 'Unsplash' } : null;
  } catch { return null; }
}
async function storeImage(srcUrl: string, name: string): Promise<{ url: string; kb: number } | null> {
  try {
    const r = await fetch(srcUrl);
    const ct = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !/^image\/(jpeg|png|webp)$/.test(ct)) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.length > 300 * 1024) return null; // keep covers under 300 KB
    const ext = ct === 'image/png' ? 'png' : ct === 'image/webp' ? 'webp' : 'jpg';
    const path = `auto-blog/${Date.now()}-${name}.${ext}`;
    const up = await fetch(`${URL_}/storage/v1/object/portfolio/${path}`, { method: 'POST', headers: { apikey: SVC, Authorization: `Bearer ${SVC}`, 'Content-Type': ct, 'x-upsert': 'true' }, body: bytes });
    if (!up.ok) return null;
    return { url: `${URL_}/storage/v1/object/public/portfolio/${path}`, kb: Math.round(bytes.length / 1024) };
  } catch { return null; }
}

/* ---------- helpers ---------- */
const slugify = (t: string) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const words = (s: string) => (s || '').trim().split(/\s+/).filter(Boolean).length;
const HEALTH = ['injury', 'injured', 'pain', 'treatment', 'dosage', 'medicine', 'physio', 'rehab', 'doctor', 'diet', 'calorie', 'supplement', 'disease', 'diabetes'];
function pickLinks(posts: any[], text: string): Array<{ title: string; slug: string; url: string }> {
  const ws = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3));
  return posts.map((p) => ({ p, s: String((p.title || '') + ' ' + (p.tags || '') + ' ' + (p.focus_keyword || '')).toLowerCase().split(/[^a-z0-9]+/).filter((w) => ws.has(w)).length }))
    .sort((a, b) => b.s - a.s).slice(0, 3).map((x) => ({ title: x.p.title, slug: x.p.slug, url: '/blog/' + x.p.slug }));
}

function quality(post: any, existingSlugs: string[], existingTitles: string[]) {
  const reasons: string[] = [];
  const kw = (post.focus_keyword || '').trim().toLowerCase(), title = (post.title || '').trim(), slug = post.slug || '', body = post.content || '';
  const st = (post.seo_title || '').trim() || title, md = (post.meta_description || '').trim(), wc = words(body);
  const first = body.split(/\s+/).slice(0, 130).join(' ').toLowerCase();
  const h2 = body.match(/^## .+$/gm) || [], h1 = body.match(/^# .+$/gm) || [], deep = body.match(/^#{4,} .+$/gm) || [];
  const imgs = body.match(/!\[[^\]]*\]\([^)]*\)/g) || [];
  const sw = slug.split('-').filter(Boolean).length;
  const domains = new Set((post.sources || []).map((s: any) => { try { return new URL(s.url).hostname; } catch { return ''; } }).filter(Boolean));
  const checks: Array<[boolean, string]> = [
    [!!kw && title.toLowerCase().includes(kw), 'Focus keyword in title'],
    [!!kw && slug.includes(kw.replace(/\s+/g, '-')), 'Focus keyword in slug'],
    [!!kw && first.includes(kw), 'Focus keyword in first lines'],
    [!!kw && h2.some((h: string) => h.toLowerCase().includes(kw)), 'Focus keyword in an H2'],
    [!!kw && md.toLowerCase().includes(kw), 'Focus keyword in meta description'],
    [st.length > 0 && st.length <= 60, 'SEO title 60 characters or less'],
    [md.length >= 140 && md.length <= 160, 'Meta description 140-160 characters'],
    [/^[a-z0-9-]+$/.test(slug) && sw >= 3 && sw <= 6 && !existingSlugs.includes(slug), 'Slug valid, 3-6 words and unique'],
    [wc >= 800, `At least 800 words (now ${wc})`],
    [h1.length === 0 && deep.length === 0 && h2.length >= 3, 'H2/H3 only, no H1, at least 3 H2'],
    [!!post.cover_url && imgs.every((i: string) => /^!\[[^\]]+\]\(/.test(i)), 'Cover image present and all images have alt text'],
    [Array.isArray(post.internal_links) && post.internal_links.length >= 2, '2-3 internal links to published posts'],
    [Array.isArray(post.faqs) && post.faqs.length >= 3, '3-5 FAQs'],
    [Array.isArray(post.sources) && post.sources.length >= 2 && domains.size >= 2, '2+ working sources from different websites'],
    [!/\[Add your|\[needs verification|placeholder/i.test(body), 'No placeholders'],
  ];
  let score = 0;
  for (const [ok, name] of checks) { if (ok) score++; else reasons.push('Failed: ' + name); }
  if (existingTitles.includes(title.toLowerCase())) reasons.push('A post with this title already exists');
  return { passed: reasons.length === 0, score, reasons };
}

/* ---------- ping (owner only): checks secrets, settings row and Gemini ---------- */
async function ping() {
  const secrets = { GEMINI_API_KEY: !!GEMINI_KEY, AUTO_BLOG_SECRET: !!SECRET, SUPABASE_URL: !!URL_, SUPABASE_SERVICE_ROLE_KEY: !!SVC };
  let settings_row = false, settings_dbg: string | null = null;
  try { settings_row = (await dbSelect('auto_blog_settings', 'id=eq.1&select=id')).length > 0; } catch (e) { settings_dbg = errMsg(e); }
  let test: Record<string, unknown>;
  try {
    const g = await gemini('Reply briefly.', 'say ok', { max: 20, temp: 0 });
    test = { status: 'ok', model: g.model, message: 'Gemini responded: ' + g.text.slice(0, 80) };
  } catch (e) { test = { status: 'error', model: GEMINI_MODELS[0], message: errMsg(e) }; }
  const ok = secrets.GEMINI_API_KEY && settings_row && test.status === 'ok';
  return json({ ok, secrets, settings_row, settings_dbg, gemini: test }, ok ? 200 : 500);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  try {
    const b = await req.json();
    const authHeader = req.headers.get('Authorization');
    const secretHeader = req.headers.get('x-auto-blog-secret') || '';

    if (b.action === 'ping') {
      if (!(await isOwner(authHeader))) return json({ error: 'Authentication required. Sign in as admin.' }, 401);
      return await ping();
    }

    /* ----- suggest topics (owner only) ----- */
    if (b.action === 'suggest_topics') {
      if (!(await isOwner(authHeader))) return json({ error: 'Authentication required. Sign in as admin.' }, 401);
      const system = String(b.system || '').slice(0, 4000), user = String(b.user || '').slice(0, 4000);
      if (!user) return json({ error: 'Missing prompt' }, 400);
      const g = await gemini(system || 'You suggest blog topics. Return only JSON.', user, { max: 1500, temp: 0.6, json: true });
      let topics = parseJson(g.text);
      if (topics && !Array.isArray(topics)) topics = topics.topics || [];
      return json({ topics: Array.isArray(topics) ? topics : [] });
    }

    /* ----- run the agent ----- */
    const scheduler = !!SECRET && secretHeader === SECRET;
    if (!scheduler && !(await isOwner(authHeader))) return json({ error: 'Authentication required. Sign in as admin or provide the scheduler secret.' }, 401);
    const forced = !scheduler && !!b.force_run;

    const settings = (await dbSelect('auto_blog_settings', 'id=eq.1&select=*'))[0];
    if (!settings) return json({ error: 'Auto blog settings not found. Run the schema migration.' }, 500);
    if (!settings.enabled && !forced) return json({ error: 'Auto blog is disabled. Turn it on in the admin settings (or use Run now).' }, 400);

    if (scheduler) {
      const day = new Date().toLocaleDateString('en-US', { weekday: 'short', timeZone: settings.timezone || 'Asia/Kolkata' });
      const days = String(settings.schedule_days || '').split(',').map((s: string) => s.trim());
      if (!days.includes(day)) return json({ result: 'skipped', status: `Today (${day}) is not a scheduled day` });
    }

    // daily limits (India time)
    const ist = new Date(Date.now() + 19800000); ist.setUTCHours(0, 0, 0, 0);
    const startOfDay = new Date(ist.getTime() - 19800000).toISOString();
    const today = await dbSelect('auto_blog_run_log', `run_at=gte.${encodeURIComponent(startOfDay)}&select=result,ai_calls`);
    const usedCalls = today.reduce((n: number, r: any) => n + (r.ai_calls || 0), 0), madePosts = today.filter((r: any) => r.result === 'success' || r.result === 'draft_saved').length;
    if (usedCalls + 4 > (settings.ai_daily_cap || 10)) return json({ result: 'skipped', status: `Daily AI limit reached (${usedCalls}/${settings.ai_daily_cap}). Try tomorrow.` });
    if (scheduler && madePosts >= (settings.max_posts_per_day || 1)) return json({ result: 'skipped', status: 'Already made a post today (limit 1 per day).' });

    // pick the topic
    const due = (t: any) => {
      if (!t.schedule_date) return true;
      const at = Date.parse(`${t.schedule_date}T${String(t.schedule_time || settings.default_publish_time || settings.schedule_time || '09:00').slice(0, 5)}:00+05:30`);
      return Number.isFinite(at) && at <= Date.now();
    };
    let topicRow: any = null;
    if (b.topic_id) {
      topicRow = (await dbSelect('topic_queue', `id=eq.${encodeURIComponent(String(b.topic_id))}&select=*`))[0] || null;
      if (topicRow && !forced && !scheduler && !due(topicRow)) return json({ result: 'skipped', status: `Topic is scheduled for ${topicRow.schedule_date}` });
    } else {
      topicRow = (await dbSelect('topic_queue', 'status=eq.queued&order=created_at.asc&select=*')).find(due) || null;
    }
    if (!topicRow) { await dbInsert('auto_blog_run_log', { topic: 'No due queued topics available', result: 'skipped', status: 'skipped', ai_calls: 0 }); return json({ result: 'skipped', status: 'No due queued topics available', errors: null }); }

    const { topic, focus_keyword, language } = topicRow;
    const reader = topicRow.target_reader || settings.default_target_reader || 'Beginners and students';
    const about = settings.about_blog || '';
    const posts = await dbSelect('blog_posts', 'select=title,slug,tags,focus_keyword,status,published_at');
    const existingSlugs = posts.map((p) => p.slug).filter(Boolean), existingTitles = posts.map((p) => String(p.title || '').toLowerCase().trim()).filter(Boolean);
    const live = posts.filter((p) => (p.status === 'published' || p.status === 'scheduled') && p.published_at && new Date(p.published_at) <= new Date());
    let aiCalls = 0;
    const skip = async (why: string, status: string, code = 500) => {
      // a temporary AI or network error keeps the topic in the queue so it can be tried again
      const temporary = status === 'research_error' || status === 'draft_error';
      await dbUpdate('topic_queue', topicRow.id, { ...(temporary ? {} : { status: 'skipped' }), reason: why.slice(0, 300), last_checked_at: new Date().toISOString() });
      await dbInsert('auto_blog_run_log', { topic, focus_keyword, result: 'failed', status, errors: why.slice(0, 500), ai_calls: aiCalls });
      return json({ result: 'failed', status, errors: why, error: why }, code);
    };

    /* 1) research with Google Search grounding */
    let findings = '', sources: Source[] = [];
    try {
      const g = await gemini(`You are a research assistant for Punit Kundu's blog. Use Google Search to find CURRENT, REAL information.
Rules: prefer official bodies, universities, journals, reputable publishers and government sites. Never use social media or AI-written pages as the only source. If sources are weak or disagree, say so. Never invent studies, statistics, quotes or links. Write in ${language}.
Return plain text: a clear summary of the key facts a beginner needs (with numbers only if a source states them), organised by sub-topic. Name the source of each fact in brackets.`,
        `Topic: ${topic}\nFocus keyword: ${focus_keyword}\nTarget reader: ${reader}`, { max: 2500, temp: 0.4, search: true });
      aiCalls++; findings = g.text; sources = await resolveSources(g.chunks);
    } catch (e) { console.error('Google Search research not available:', errMsg(e)); }
    if (sources.length < 2) {
      const backup = await openSources(focus_keyword || topic);
      findings = backup.findings; sources = backup.sources;
    }
    if (sources.length < 2) return await skip('Fewer than 2 working sources were found, so no post was written.', 'sources_error', 200);

    /* 2) write the draft */
    let draft: any;
    try {
      const g = await gemini(`You are Punit Kundu's Blog Agent. Write a complete SEO blog post in ${language} for Punit Kundu (fast bowler from Kaithal, Haryana, founder of Kundu Naturals, AI developer).
STRICT RULES:
- If the RESEARCH FINDINGS are not about this topic, return {"content": ""} and nothing else.
- Blog brief: ${about}
- Target reader: ${reader}
- Use ONLY facts from the RESEARCH FINDINGS. Never invent statistics, quotes, names, dates, studies, links or personal experiences. Never write in first person about Punit's own experience.
- Name the source (publisher name) in the text for every number, date or health/fitness claim. If a claim is not in the research, leave it out.
- Health, injury or diet topics: add the line "Talk to a doctor or physiotherapist before starting any new routine." and NEVER give treatment or dosage advice.
- Headings: use "## " for H2 and "### " for H3. No H1 and nothing deeper than H3. At least 4 H2 sections.
- Focus keyword "${focus_keyword}" naturally in the title, the first 2-3 lines, one H2 and the meta description.
- 1000-1500 words, short paragraphs, specific and useful, no filler, simple language. Use Indian units. No clickbait.
- Do NOT write an FAQ section inside the content and do NOT add an author box; they are added separately.
Return ONLY JSON with these keys: {"title": "40-65 characters","slug": "3-6 words","excerpt": "max 200 characters","content": "markdown","seo_title": "max 60 characters","meta_description": "140-160 characters","category": "one short name","tags": ["3-6 lowercase tags of 1-3 words"],"faqs": [{"q": "...","a": "2-4 lines"}] (3-5 items),"facts": ["every number, date, name and claim in the article, each with its source name"],"headings": ["every H2 text"],"alt_text": "5-15 words describing a suitable cover image"}`,
        `RESEARCH FINDINGS:\n${findings}\n\nVERIFIED SOURCES:\n${sources.map((s, i) => `${i + 1}. ${s.title} (${s.publisher}) ${s.url}`).join('\n')}\n\nFocus keyword: ${focus_keyword}\nTopic: ${topic}\nLanguage: ${language}`,
        { max: 6000, temp: 0.5, json: true });
      aiCalls++; draft = parseJson(g.text);
      if (!draft || typeof draft !== 'object' || !draft.content) throw new Error('The AI draft could not be read, or the sources found were not about this topic');
    } catch (e) { return await skip(`Draft failed: ${errMsg(e)}`, 'draft_error'); }

    // clean the draft
    let content = String(draft.content).replace(/^#\s+/gm, '## ').replace(/^#{4,}\s+/gm, '### ').trim();
    const title = String(draft.title || topic).trim();
    let slug = slugify(draft.slug || focus_keyword).split('-').slice(0, 6).join('-');
    if (!slug.includes(slugify(focus_keyword))) slug = slugify(focus_keyword).split('-').slice(0, 6).join('-');
    if (existingSlugs.includes(slug)) { let n = 2; while (existingSlugs.includes(`${slug}-${n}`)) n++; slug = `${slug}-${n}`; }
    const tags = (Array.isArray(draft.tags) ? draft.tags : String(draft.tags || '').split(',')).map((t: unknown) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 6);

    /* 3) cover image */
    let coverUrl = topicRow.image_url || '', coverAlt = topicRow.image_alt || String(draft.alt_text || ''), coverSource = topicRow.image_source === 'upload' ? 'upload' : 'url', warn = '';
    if (!coverUrl) {
      const stock = (await pexels(`${topic}`)) || (await unsplash(`${topic}`)) || (await pexels(focus_keyword)) || (await unsplash(focus_keyword));
      if (stock && stock.url) {
        const saved = await storeImage(stock.url, slugify(topic).slice(0, 40));
        if (saved) { coverUrl = saved.url; coverSource = 'upload'; content += `\n\n*Cover photo by [${stock.photographer}](${stock.page}) on ${stock.site}.*`; }
        else warn = 'Cover image could not be saved (too big or not an image). Add a cover manually.';
      } else warn = 'No cover image found. Add PEXELS_API_KEY or UNSPLASH_ACCESS_KEY in Supabase secrets, or add a cover manually.';
    }
    if (words(coverAlt) < 5 || words(coverAlt) > 15) coverAlt = `Illustration for the blog post about ${focus_keyword}`.split(/\s+/).slice(0, 15).join(' ');

    /* 4) quality gates */
    const internal = live.length >= 2 ? pickLinks(live, `${topic} ${focus_keyword} ${title}`) : [];
    const post: any = { title, slug, focus_keyword, seo_title: String(draft.seo_title || '').trim(), meta_description: String(draft.meta_description || '').trim(), excerpt: String(draft.excerpt || '').trim().slice(0, 200), content, cover_url: coverUrl, cover_alt: coverAlt, internal_links: internal, faqs: Array.isArray(draft.faqs) ? draft.faqs.slice(0, 5) : [], sources };
    const q = quality(post, existingSlugs, existingTitles);
    const fail: string[] = [...q.reasons];
    const text = `${title} ${content} ${focus_keyword}`.toLowerCase();
    if (HEALTH.some((t) => text.includes(t))) fail.push('Health, injury or diet topic: stays a draft for your approval (safety rule)');
    if (settings.mode === 'auto_publish' && q.passed) fail.push('Auto-publish is held back: the Blog Agent guide needs your "Facts Checked" tick before publishing');
    if (warn) fail.push(warn);

    /* 5) save as DRAFT (never published by the agent) */
    const now = new Date().toISOString();
    const row = {
      title, slug, focus_keyword, seo_title: post.seo_title, meta_description: post.meta_description, excerpt: post.excerpt, content,
      category: topicRow.category || settings.default_category || draft.category || 'crk', tags: tags.join(', '),
      cover_url: coverUrl, cover_alt: coverAlt, cover_source: coverSource, experience_notes: '', target_reader: reader, language,
      status: 'draft', published: false, published_at: null, updated_at: now, author_name: settings.default_author || 'Punit Kundu',
      read_minutes: Math.max(1, Math.round(words(content) / 200)), canonical_url: `/blog/${slug}`, noindex: false,
      sources, facts: Array.isArray(draft.facts) ? draft.facts.map(String) : [], facts_checked: false, internal_links: internal, faqs: post.faqs,
      headings: Array.isArray(draft.headings) ? draft.headings.join('\n') : String(draft.headings || ''),
      manual_ticks: { readFull: false, expTrue: false, imagesOwn: false, factIndexes: [] }, seo_score: q.score,
      is_ai_generated: true, sources_verified: sources.length >= 2, auto_run_id: null,
    };
    const ins = await dbInsert('blog_posts', row);
    if (ins.error || !ins.data) return await skip(`Could not save the post: ${ins.error}`, 'db_error');
    const inserted = ins.data;
    await dbUpdate('topic_queue', topicRow.id, { status: 'used', used_at: now, used_for_post_id: inserted.id, last_checked_at: now });
    const result = q.passed && !warn ? 'success' : 'draft_saved';
    const log = await dbInsert('auto_blog_run_log', { topic, focus_keyword, result, status: 'draft', errors: fail.length ? fail.join('; ').slice(0, 1500) : null, post_id: inserted.id, post_slug: slug, ai_calls: aiCalls });
    if (log.data?.id) await dbUpdate('blog_posts', inserted.id, { auto_run_id: log.data.id });

    return json({ ok: true, result, status: 'draft', post_id: inserted.id, post_slug: slug, title, seo_score: q.score, quality_passed: q.passed, fail_reasons: fail, sources, cover_url: coverUrl, image_warning: warn, ai_calls: aiCalls, message: 'Saved as draft for your review. Read it, check every fact, add your own experience, then publish.' });
  } catch (e) {
    console.error('auto-blog-agent error:', errMsg(e));
    return json({ error: errMsg(e) }, 500);
  }
});
