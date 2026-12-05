import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY');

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

/* ------------------------------------------------------------------ */
/* Single LLM helper. Provider: OpenAI. To swap providers, replace    */
/* the call inside chat() and keep the mode dispatch unchanged.       */
/* ------------------------------------------------------------------ */
async function chat(system: string, user: string, maxTokens: number, temperature: number): Promise<string> {
  if (!OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured on the server');
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${OPENAI_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature,
      max_tokens: maxTokens
    })
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error?.message || 'AI request failed');
  }
  return data.choices?.[0]?.message?.content || '';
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

Return exactly the JSON shape requested for each mode. No markdown fences, no extra prose.`;

/* ------------------------------------------------------------------ */
/* Mode prompts                                                       */
/* ------------------------------------------------------------------ */
function promptFor(mode: string, b: any): string {
  const { title, content, focus_keyword, language, experience_notes, target_reader, slug, excerpt, cover_alt, category, tags } = b;
  const notes = experience_notes ? `\nExperience notes (use only these):\n${experience_notes}` : '';
  const reader = target_reader ? `\nTarget reader: ${target_reader}` : '';
  const lang = language || 'English';

  switch (mode) {
    case 'draft':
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

    case 'seo_title':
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
    const b = await req.json();
    const { mode } = b;
    if (!mode) return json({ error: "mode is required" }, 400);

    const prompt = promptFor(mode, b);
    if (!prompt) return json({ error: "Invalid mode" }, 400);

    let maxTokens = 1200, temperature = 0.5;
    if (mode === 'draft') { maxTokens = 2500; temperature = 0.6; }
    else if (mode === 'title' || mode === 'slug' || mode === 'category') { maxTokens = 400; temperature = 0.5; }
    else if (mode === 'excerpt' || mode === 'seo_title' || mode === 'meta_description' || mode === 'alt_text') { maxTokens = 250; temperature = 0.4; }
    else if (mode === 'tags' || mode === 'faq' || mode === 'facts' || mode === 'internal_links') { maxTokens = 900; temperature = 0.5; }
    else if (mode === 'improve' || mode === 'continue') { maxTokens = 1800; temperature = 0.5; }

    const text = await chat(SYSTEM_PROMPT, prompt, maxTokens, temperature);

    // Parse JSON for structured modes, raw text otherwise.
    const structured = ['title','slug','tags','faq','facts','internal_links'];
    if (structured.includes(mode)) {
      let parsed;
      try { parsed = JSON.parse(text); } catch {
        // Try to extract a JSON array from the text
        const m = text.match(/\[[\s\S]*\]/);
        parsed = m ? JSON.parse(m[0]) : [];
      }
      if (!Array.isArray(parsed)) parsed = [];
      return json({ [mode]: parsed });
    }

    if (mode === 'draft') {
      let parsed = { title: '', content: text, facts: [], headings: [] };
      try { parsed = JSON.parse(text); } catch {
        // Not JSON: treat whole text as content, extract a title from first H2/H1 line
        const titleLine = text.match(/^#+\s+(.+)$/m);
        parsed = { title: titleLine ? titleLine[1].trim() : '', content: text, facts: [], headings: [] };
      }
      return json(parsed);
    }

    return json({ [mode]: text.trim() });

  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'AI request failed' }, 500);
  }
});
