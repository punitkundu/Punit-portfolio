// ai-writer: ONE clean function for the Blog Agent (admin panel).
// - Only the portfolio owner can call it (checked from the login token).
// - Accepts "mode" or "action". Works with the new admin (outline, write, seo ...) and the older one (full_draft, title, slug ...).
// - AI provider: Gemini (secret GEMINI_API_KEY) and/or Groq (secret GROQ_API_KEY). If both exist, Gemini is tried first and Groq is the backup.
//   Optional secrets: GEMINI_MODEL, GROQ_MODEL, AI_PROVIDER ("gemini" or "groq").
const OWNER = 'kundupunit927@gmail.com';
const GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'];
const ACCEPTED = ['outline', 'write', 'seo', 'links', 'review', 'facts', 'category', 'improve', 'continue', 'image',
  'full_draft', 'title', 'slug', 'excerpt', 'meta_title', 'meta_description', 'alt_text', 'tags', 'faq', 'internal_links'];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
// every answer carries ok: true / false because the admin panel reads it
const json = (b: Record<string, unknown>, s = 200) =>
  new Response(JSON.stringify({ ok: s < 400, ...b }), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

// simple rate limit: 60 calls per hour
const hits: number[] = [];
function limited(): number {
  const now = Date.now();
  while (hits.length && now - hits[0] > 3600_000) hits.shift();
  if (hits.length >= 60) return Math.ceil((3600_000 - (now - hits[0])) / 1000);
  hits.push(now);
  return 0;
}

type Opts = { json?: boolean; max: number; temp: number };
const modelError = /model|decommission|not found|does not exist|deprecated|unsupported|quota|429/i;

async function askGemini(key: string, system: string, user: string, o: Opts): Promise<string> {
  const custom = (Deno.env.get('GEMINI_MODEL') || '').trim();
  const models = [...new Set([custom, ...GEMINI_MODELS].filter(Boolean))];
  let lastErr = 'Gemini request failed';
  for (const model of models) {
    const gen: Record<string, unknown> = { temperature: o.temp, maxOutputTokens: o.max + 2000 };
    if (o.json) gen.responseMimeType = 'application/json';
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: gen }),
    });
    const raw = await r.text();
    let d: any = {};
    try { d = JSON.parse(raw); } catch { /* not json */ }
    if (r.ok) {
      const text = (d.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('').trim();
      if (text) return text;
      lastErr = `Gemini (${model}) returned an empty answer`;
      continue;
    }
    lastErr = `Gemini (${r.status}) ${model}: ${d?.error?.message || raw.slice(0, 200)}`;
    console.error(lastErr);
    if (!modelError.test(lastErr)) break;
  }
  throw new Error(lastErr);
}

async function askGroq(key: string, system: string, user: string, o: Opts): Promise<string> {
  const custom = (Deno.env.get('GROQ_MODEL') || '').trim();
  const models = [...new Set([custom, ...GROQ_MODELS].filter(Boolean))];
  let lastErr = 'Groq request failed';
  for (const model of models) {
    const reasoning = model.startsWith('openai/gpt-oss');
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, temperature: o.temp, max_tokens: reasoning ? o.max + 2500 : o.max,
        ...(reasoning ? { reasoning_effort: 'low' } : {}),
        ...(o.json ? { response_format: { type: 'json_object' } } : {}),
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
    });
    const raw = await r.text();
    let d: any = {};
    try { d = JSON.parse(raw); } catch { /* not json */ }
    if (r.ok) {
      const text = String(d.choices?.[0]?.message?.content || '').trim();
      if (text) return text;
      lastErr = `Groq (${model}) returned an empty answer`;
      continue;
    }
    lastErr = `Groq (${r.status}) ${model}: ${d?.error?.message || raw.slice(0, 200)}`;
    console.error(lastErr);
    if (!modelError.test(lastErr)) break;
  }
  throw new Error(lastErr);
}

async function ask(system: string, user: string, o: Opts): Promise<string> {
  const gem = (Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY') || '').trim(), groq = (Deno.env.get('GROQ_API_KEY') || '').trim();
  const pref = (Deno.env.get('AI_PROVIDER') || '').trim().toLowerCase();
  const order: string[] = [];
  const add = (p: string) => { if (!order.includes(p) && ((p === 'gemini' && gem) || (p === 'groq' && groq))) order.push(p); };
  add(pref === 'groq' ? 'groq' : 'gemini'); add('groq'); add('gemini');
  if (!order.length) throw new Error('No AI key found. Add GEMINI_API_KEY or GROQ_API_KEY in Supabase > Edge Functions > Secrets.');
  const errs: string[] = [];
  for (const p of order) {
    try { return p === 'gemini' ? await askGemini(gem, system, user, o) : await askGroq(groq, system, user, o); }
    catch (e) { errs.push(e instanceof Error ? e.message : String(e)); }
  }
  throw new Error(errs.join(' | '));
}
async function askJson(system: string, user: string, max: number, temp = 0.3) {
  const raw = await ask(system, user, { json: true, max, temp });
  const clean = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(clean); } catch {
    const m = clean.match(/[\[{][\s\S]*[\]}]/);
    if (m) { try { return JSON.parse(m[0]); } catch { /* fall through */ } }
    throw new Error('AI returned an unreadable answer. Please try again.');
  }
}

// Turns a pasted link into a direct image link (works with Pinterest pin links).
async function resolveImage(input: string) {
  let u: URL;
  try { u = new URL(String(input).trim()); } catch { throw new Error('That is not a valid link'); }
  if (u.protocol !== 'https:') throw new Error('The link must start with https://');
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || /^(\d+\.){3}\d+$/.test(h) || h.includes(':') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) throw new Error('This link cannot be used');
  const upgrade = (s: string) => s.replace(/i\.pinimg\.com\/(?:170x|236x|474x)\//, 'i.pinimg.com/736x/');
  if (h.endsWith('pinimg.com') || /\.(jpe?g|png|webp|gif|avif)$/i.test(u.pathname)) return { url: upgrade(u.toString()) };
  const r = await fetch(u.toString(), { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; facebookexternalhit/1.1; +http://www.facebook.com/externalhit_uatext.php)', Accept: 'text/html,image/*' } });
  if (!r.ok) throw new Error(`Could not open that link (${r.status}). Open the image, right click and choose Copy image address.`);
  if ((r.headers.get('content-type') || '').startsWith('image/')) return { url: upgrade(r.url) };
  const html = (await r.text()).slice(0, 400000);
  const m = html.match(/<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["']/i);
  if (!m) throw new Error('No image found on that page. Open the image, right click and choose Copy image address.');
  const out = upgrade(new URL(m[1].replace(/&amp;/g, '&'), r.url).toString());
  if (!out.startsWith('https://')) throw new Error('The link must start with https://');
  return { url: out };
}

const RULES = `RULES (follow every one):
- Never make up facts: no fake numbers, studies, quotes, prices or dates.
- Stay on topic. Do not mix in things from other subjects.
- Use Indian units: metres, kg, rupees.
- For personal experience use ONLY the writer's Experience Notes. Never invent experiences, stories or results.
- Write for the reader. Never talk to the writer inside the blog.
- No clickbait and no false promises.
- Put the focus keyword in the title, the first 2 to 3 lines and one H2. Do not repeat it too much.
- Simple language. Short paragraphs of 2 to 4 lines.
- Headings: use '## ' for H2 and '### ' for H3. Never use a single '#' (no H1 inside the content) and never go deeper than H3.`;
const WHO = `You write for Punit Kundu (fast bowler from Kaithal, Haryana, founder of Kundu Naturals, video editor, AI-assisted app developer).`;
const langRule = (l: string) =>
  l === 'Hindi' ? 'Write ONLY in Hindi (Devanagari script).' :
  l === 'Hinglish' ? 'Write ONLY in Hinglish: Hindi written in Roman (English) letters. Do not use Devanagari.' :
  'Write ONLY in simple English.';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  try {
    const auth = req.headers.get('Authorization') || '';
    const u = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, { headers: { Authorization: auth, apikey: Deno.env.get('SUPABASE_ANON_KEY') || '' } });
    const user = u.ok ? await u.json() : null;
    if (!user) return json({ error: 'Authentication required. Sign in as admin.' }, 401);
    if (user.email !== OWNER) return json({ error: 'Not allowed' }, 403);
    const wait = limited();
    if (wait) return json({ error: `Rate limit reached. Try again in ${wait} seconds.` }, 429);

    const b = await req.json();
    const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n);
    let mode = String(b.mode ?? b.action ?? '').trim();
    if (mode === 'seo_title') mode = 'meta_title';
    if (!mode) return json({ error: 'mode (or action) is required', acceptedModes: ACCEPTED }, 400);

    // "Test AI connection" button
    if (mode === 'ping') {
      const secrets = { GEMINI_API_KEY: !!(Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY')), GROQ_API_KEY: !!Deno.env.get('GROQ_API_KEY'), AUTO_BLOG_SECRET: !!Deno.env.get('AUTO_BLOG_SECRET'), SUPABASE_URL: !!Deno.env.get('SUPABASE_URL'), SUPABASE_SERVICE_ROLE_KEY: !!Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') };
      try {
        const t = await ask('Reply briefly.', 'say ok', { max: 20, temp: 0 });
        return json({ secrets, settings_row: true, gemini: { status: 'ok', model: GEMINI_MODELS[0], message: 'AI responded: ' + t.slice(0, 80) } });
      } catch (e) {
        return json({ secrets, settings_row: true, gemini: { status: 'error', model: GEMINI_MODELS[0], message: e instanceof Error ? e.message : String(e) } }, 500);
      }
    }

    if (!ACCEPTED.includes(mode)) return json({ error: `Unknown mode "${mode}". Accepted modes: ${ACCEPTED.join(', ')}`, acceptedModes: ACCEPTED, received: mode }, 400);

    if (mode === 'image') return json(await resolveImage(clip(b.url, 1000)));

    const keyword = clip(b.keyword ?? b.focus_keyword, 120), lang = clip(b.language || 'English', 20), reader = clip(b.reader ?? b.target_reader, 300);
    const category = clip(b.category, 60), notes = clip(b.experience ?? b.experience_notes, 2000), title = clip(b.title, 200), content = clip(b.content, 14000);
    const ctxLine = `Focus keyword: ${keyword || '(none)'}\nTarget reader: ${reader || '(none)'}\nCategory: ${category || '(none)'}\nWriter's experience notes:\n${notes || '(none)'}`;

    // ---------- new admin modes ----------
    if (mode === 'outline') {
      if (!keyword || !notes.trim()) return json({ error: 'Add the focus keyword and your experience notes first' }, 400);
      const system = `You plan SEO blog posts. ${WHO}\n${RULES}\n${langRule(lang)}\nReturn ONLY a JSON object:\n{"titles": [exactly 3 different title options, each 40 to 65 characters, each includes the focus keyword, honest and clear],\n "outline": "the heading plan as text, one heading per line. Use '## ' for H2 headings (5 to 8 of them, one contains the focus keyword) and '### ' for H3 headings under them (only where needed). Do not include an FAQ heading. Do not include an H1."}`;
      const out = await askJson(system, ctxLine, 900, 0.5);
      return json({ titles: (out.titles || []).slice(0, 3), outline: String(out.outline || '') });
    }

    if (mode === 'write' || mode === 'full_draft') {
      const outline = clip(b.outline, 3000), legacy = mode === 'full_draft';
      if (!legacy && (!title || !outline.trim() || !keyword || !notes.trim())) return json({ error: 'Title, approved outline, keyword and experience notes are required' }, 400);
      const system = `You write SEO blog posts. ${WHO}\n${RULES}\n${langRule(lang)}\nFormat:\n${legacy ? '- The first line must be: TITLE: <SEO title under 65 characters>. Then a blank line.\n' : ''}- Output the article in Markdown only. Do NOT write the title inside the article or any H1.\n- ${outline.trim() ? 'Follow the approved outline exactly.' : 'Use 5 to 8 H2 headings.'}\n- Start with a short intro of 2 to 3 lines that contains the focus keyword.\n- 900 to 1300 words in total. Use bullet points where helpful.\n- Use the writer's Experience Notes in at least 2 places, in first person, using only what the notes say.\n- End with a short conclusion. Do NOT write an FAQ section.\n- After the article add a line containing exactly ===FACTS=== and then a list, one item per line starting with '- ', of EVERY number, name, date, measurement and factual claim you wrote. If there are none, write '- (no numbers or facts)'.`;
      const text = await ask(system, `Title: ${title || '(write a good one)'}\n${ctxLine}\n\nApproved outline:\n${outline || '(none)'}`, { max: 4500, temp: 0.6 });
      const [rawArticle, rawFacts = ''] = text.split(/\n?===FACTS===\n?/);
      const tm = rawArticle.match(/^TITLE:\s*(.+)\n+/i), article = (tm ? rawArticle.slice(tm[0].length) : rawArticle).trim();
      const facts = rawFacts.split('\n').map((l) => l.replace(/^[-*\s]+/, '').trim()).filter((l) => l && !/^\(no numbers/i.test(l));
      const headings = (article.match(/^#{2,3} .+$/gm) || []).map((h) => h.replace(/^#+\s*/, ''));
      return json({ title: tm ? tm[1].trim() : '', content: article, facts, headings });
    }

    if (mode === 'seo') {
      if (!content.trim() && !title.trim()) return json({ error: 'Write the blog or a title first' }, 400);
      const want: string[] = Array.isArray(b.fields) && b.fields.length ? b.fields : ['titles', 'slug', 'meta_title', 'meta_description', 'excerpt', 'tags', 'alt_text', 'faqs'];
      const spec: Record<string, string> = {
        titles: '"titles": exactly 3 title options, each 40 to 65 characters, each includes the focus keyword, clear and honest, no clickbait',
        slug: '"slug": 3 to 6 words, only small letters and hyphens, includes the focus keyword, small words like a, the, of, to, in, how removed',
        meta_title: '"meta_title": maximum 60 characters in total, format "Blog Title | Punit Kundu", keyword near the start',
        meta_description: '"meta_description": 140 to 160 characters, uses the focus keyword once, tells the reader what they will get',
        excerpt: '"excerpt": maximum 200 characters, 1 to 2 lines, plain summary for the blog list',
        tags: '"tags": 3 to 6 tags, all small letters, each 1 to 3 words, comma separated in one string',
        alt_text: '"alt_text": one short sentence of 5 to 15 words describing a suitable cover image for this blog',
        faqs: '"faqs": 3 to 5 real questions people ask, as [{"q": "...", "a": "..."}], each answer 2 to 4 lines and fully consistent with the article, no new facts',
      };
      const system = `You are an SEO editor. ${WHO}\n${RULES}\n${langRule(lang)} (slug stays in English letters.)\nReturn ONLY a JSON object with exactly these keys:\n${want.filter((k) => spec[k]).map((k) => '- ' + spec[k]).join('\n')}\nBase everything strictly on the article. Do not invent facts.`;
      return json(await askJson(system, `Focus keyword: ${keyword}\nCategory: ${category}\nTitle: ${title}\n\nArticle:\n${content}`, 1800, 0.4));
    }

    if (mode === 'links') {
      const cands = (Array.isArray(b.candidates) ? b.candidates : []).slice(0, 60).map((c: any) => ({ slug: clip(c.slug, 120), title: clip(c.title, 200), excerpt: clip(c.excerpt, 200) }));
      if (!cands.length) return json({ slugs: [] });
      const out = await askJson(`You choose internal links for a blog. From the CANDIDATE list choose the 2 to 3 posts most relevant to the article. Never invent a slug. Return ONLY JSON: {"slugs": ["slug", ...]}`, `Article title: ${title}\n\nArticle:\n${content.slice(0, 5000)}\n\nCANDIDATES:\n${JSON.stringify(cands)}`, 400, 0.2);
      const ok = new Set(cands.map((c: any) => c.slug));
      return json({ slugs: (Array.isArray(out.slugs) ? out.slugs : []).filter((s: string) => ok.has(s)).slice(0, 3) });
    }

    if (mode === 'review' || mode === 'facts') {
      if (!content.trim()) return json({ error: 'Write some blog text first' }, 400);
      const factsOnly = mode === 'facts';
      const system = `You are a careful fact-checker and editor. Return ONLY JSON: {"facts": [every number, name, date, measurement, price and factual claim in the article, as short strings so the writer can check each one]${factsOnly ? '' : ', "issues": [problems found: strange or off-topic lines, mixing of other subjects, non-Indian units, clickbait or false promises, claims that look invented or wrong, lines that talk to the writer instead of the reader, a missing focus keyword in the first lines, mixed languages]'}}. ${factsOnly ? '' : 'If there are no issues return an empty list. '}Do not rewrite the article.`;
      const out = await askJson(system, `Focus keyword: ${keyword}\nLanguage: ${lang}\nTitle: ${title}\n\nArticle:\n${content}`, 1500, 0.2);
      return json({ facts: Array.isArray(out.facts) ? out.facts.map(String) : [], issues: Array.isArray(out.issues) ? out.issues.map(String) : [] });
    }

    if (mode === 'category') {
      const list: string[] = (Array.isArray(b.categories) ? b.categories : []).map((c: unknown) => clip(c, 60)).slice(0, 20);
      if (!list.length) {
        const t = await ask(`Suggest exactly one short blog category name (1 to 3 words). Return only the name.`, `Title: ${title}\nFocus keyword: ${keyword}\n${content.slice(0, 1500)}`, { max: 30, temp: 0.2 });
        return json({ category: t.replace(/["\n]/g, '').trim() });
      }
      const out = await askJson(`Choose the ONE category that best fits the blog. You must pick exactly one value from this list: ${JSON.stringify(list)}. Return ONLY JSON: {"category": "..."}`, `Title: ${title}\nFocus keyword: ${keyword}\n\n${content.slice(0, 3000)}`, 200, 0.1);
      return json({ category: list.find((c) => c === out.category) || '' });
    }

    if (mode === 'improve') {
      const sel = clip(b.selection, 6000), text = sel.trim() ? sel : content;
      if (!text.trim()) return json({ error: 'Write or select some text first' }, 400);
      const system = `You are an editor. Improve the clarity, flow and grammar of the given text.\n${RULES}\n${langRule(lang)}\n- Keep the meaning and EVERY fact exactly as written. Do not add new facts, numbers or experiences.\n- Keep the Markdown formatting and headings.\nReturn ONLY the improved text, nothing else.`;
      const out = await ask(system, `Focus keyword: ${keyword}\n\nText:\n${text}`, { max: sel.trim() ? 1800 : 4500, temp: 0.4 });
      return json({ text: out, improve: out });
    }

    if (mode === 'continue') {
      if (!content.trim()) return json({ error: 'Write the start of the blog first' }, 400);
      const system = `You continue a blog post from exactly where it stops.\n${RULES}\n${langRule(lang)}\n- Write 150 to 250 new words in the same style. Do not repeat what is already written.\n- Use only the writer's Experience Notes for personal parts. Do not invent facts.\n- Do not write a conclusion unless the article is clearly at its end. Do not write an FAQ section.\nReturn ONLY the new text in Markdown.`;
      const out = await ask(system, `Title: ${title}\n${ctxLine}\n\nArticle so far:\n${content.slice(-6000)}`, { max: 700, temp: 0.6 });
      return json({ text: out, continue: out });
    }

    // ---------- older admin modes (kept so the old buttons keep working) ----------
    const base = `${WHO}\n${RULES}\n${langRule(lang)}`;
    const info = `Title: ${title || '(none)'}\n${ctxLine}\n${content ? 'Content (first part): ' + content.slice(0, 1500) : ''}`;
    const list = async (instr: string) => { const o = await askJson(base + `\nReturn ONLY JSON: {"items": [...]}. ` + instr, info, 900, 0.5); return Array.isArray(o.items) ? o.items : []; };
    if (mode === 'title') return json({ title: (await list('Give 5 title options, 40 to 65 characters each, each with the focus keyword.')).map(String) });
    if (mode === 'slug') return json({ slug: (await list('Give 5 URL slugs, 3 to 6 words, lowercase, hyphens only.')).map((s: unknown) => slugify(String(s))) });
    if (mode === 'tags') return json({ tags: (await list('Give 3 to 6 tags, lowercase, 1 to 3 words each.')).map(String) });
    if (mode === 'faq') return json({ faq: (await list('Give 3 to 5 FAQ items as objects {"q": "...", "a": "..."} with 2 to 4 line answers.')) });
    if (mode === 'internal_links') {
      const cands = (Array.isArray(b.candidates) ? b.candidates : []).slice(0, 60);
      return json({ internal_links: cands.slice(0, 3).map((c: any) => `${clip(c.title, 100)} - /blog/${clip(c.slug, 100)}`) });
    }
    const one = async (instr: string, max: number) => (await ask(base + '\n' + instr + '\nReturn only the text, nothing else.', info, { max, temp: 0.4 })).replace(/^["']|["']$/g, '').trim();
    if (mode === 'excerpt') return json({ excerpt: await one('Write a short excerpt, maximum 200 characters.', 200) });
    if (mode === 'meta_title') return json({ meta_title: await one('Write an SEO title, maximum 60 characters, with the focus keyword.', 100) });
    if (mode === 'meta_description') return json({ meta_description: await one('Write a meta description of 140 to 160 characters with the focus keyword.', 250) });
    if (mode === 'alt_text') return json({ alt_text: await one('Write image alt text of 5 to 15 words.', 80) });

    return json({ error: 'Unknown mode', acceptedModes: ACCEPTED }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Something went wrong';
    console.error('ai-writer error:', msg);
    return json({ error: msg }, 500);
  }
});

function slugify(t: string) { return t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80); }
