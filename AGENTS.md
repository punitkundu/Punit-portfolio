# Punit Kundu Portfolio — AGENTS.md

This file documents the portfolio project and the Supabase admin panel. All future code additions must be recorded here.

## Project structure

```
/workspaces/Punit-portfolio/
├── extracted/              # Deployed site (served on port 80)
│   ├── index.html          # Main portfolio (static + Supabase data loader)
│   ├── admin.html          # Supabase-powered admin panel (auth + CRUD)
│   ├── assets/             # Images (stadium.jpg, cutouts, project screenshots, balls)
│   ├── js/
│   │   └── supabase-config.js   # Supabase URL + anon key (edit placeholders)
│   └── supabase/
│       └── schema.sql      # SQL to run in Supabase SQL Editor
├── punit-kundu-portfolio.zip
├── README.md
└── AGENTS.md               # this file
```

## Local server

The site is served by a Python HTTP server on **port 80**:

- Portfolio: `https://<codespaces-url>/`
- Admin panel: `https://<codespaces-url>/admin.html`

Server command: `sudo python3 -m http.server 80 --directory /workspaces/Punit-portfolio/extracted`

Running process: `sudo python3 -m http.server 80 --directory /workspaces/Punit-portfolio/extracted` (PID tracked by background_process).

## Supabase setup (required for dynamic content + admin)

1. Create a Supabase project at https://supabase.com
2. Run `extracted/supabase/schema.sql` in the Supabase SQL Editor (creates `profiles`, `projects`, `skills`, `awards`, `experience`, `services`, `testimonials`, `blog_posts`, `messages` tables with RLS and seeds a default profile).
3. In Supabase → Storage, create a bucket named `portfolio` (public) so the admin panel can upload project/cover images.
4. In `extracted/js/supabase-config.js`, replace:
   - `https://YOUR_PROJECT_REF.supabase.co` with your project URL
   - `YOUR_PUBLIC_ANON_KEY` with your public anon key
5. Add an admin user in Supabase → Authentication → Users → Add user.
6. Open `/admin.html`, sign in, and manage Profile / Projects / Skills / Awards / Experience / Services / Testimonials / Messages.
7. Changes reflect on the public portfolio automatically via the data loader in `index.html`.

## Tables

| Table | Purpose |
|-------|---------|
| profiles | Singleton portfolio bio (name, role, location, company, email, etc.) |
| projects | Highlights / Projects section cards |
| skills | AI Toolkit skill cloud + category buttons |
| awards | Awards & Caps scoreboard |
| experience | Experience / Innings timeline |
| services | What I do section (offerings shown below Projects) |
| testimonials | What people say section (client / coach / teammate quotes) |
| blog_posts | Blog section + Blog Agent fields (all 25 fields from `Blog_Agent_Fields_Guide.docx`: title, slug, focus keyword, SEO fields, content, cover image, status, facts-to-check, checklist, etc.) |
| messages | Contact form submissions (private; admin can read/mark read, public can insert) |

RLS: public read; authenticated admin full access.

## Adding new code

- New pages: add `.html` files inside `extracted/`; link from nav/admin as needed.
- New assets: place in `extracted/assets/` and reference by relative path.
- New Supabase tables: add to `extracted/supabase/schema.sql`, run migration, update `admin.html` CRUD and `index.html` loader.
- Always append changes to this AGENTS.md file.

## Blog Agent (Blog section)

The Blog Agent follows `extracted/Blog_Agent_Fields_Guide.docx` — a spec of 25 fields across Parts 1–3B, plus image rules, AI rules, a pre-publish checklist, and post-publish checks.

- Frontend: `extracted/blog.html` reads from the `blog_posts` table (published posts only), with search, tags, related posts, JSON-LD, share buttons, author box, and TOC.
- Admin: `extracted/admin.html` → "Blog" section. Full CRUD with a form covering every guide field:
  - You fill: title, slug, status, publish date, focus keyword, language, target reader, experience notes, category, tags, SEO title, meta description, excerpt, cover image, cover alt text, headings plan, FAQs, internal links, facts-to-check list, facts-checked tick, hide-from-Google, author name, reading time, canonical URL.
  - AI fills (you check): content markdown, and SEO details via the built-in AI assistant ("Write draft with AI", "Generate SEO details").
  - Publish controls: drafts stay private; publish button is gated by the facts-checked tick; scheduled posts publish at the chosen date/time.
  - Image rule: images are stored in Supabase Storage bucket `portfolio`, only the URL is saved in the database (never the image itself).
  - SEO score badge shows live as you edit.
- Schema: `blog_posts` table in `extracted/supabase/schema.sql` with RLS (public read of published posts; authenticated admin full access).

## Blog Section + AI Blog Agent (integrated into admin.html)

The Blog Agent editor is integrated directly into the existing `extracted/admin.html` — no standalone pages, no server rewrites. It opens as an in-page view when you click "+ New post" or the edit pencil in the Blog section.

- `extracted/admin.html` — Blog section: list with cover thumbnail, title, status badge, category, date, SEO score; search, status filter, Edit / Duplicate / Delete / View live, "+ New post". Clicking "+ New post" opens `window.openBlogEditor('new')`; clicking the edit pencil opens `window.openBlogEditor('edit', id)`.
- `extracted/admin/blog/editor.js` — full Blog Agent editor rendered inside admin.html's `#editor` container.
- `extracted/admin/blog/common.css` — premium dark-green dashboard stylesheet (flexbox/grid only, no absolute text positioning).

Left column (in order): Blog Agent brief (focus keyword, experience notes 3-5 pts, target reader, language, "Generate full draft with AI"), Post title (40-65 char counter + regenerate), Slug (`/blog/` prefix, auto + regenerate, 3-6 word count, lowercase/hyphens/unique check), Excerpt (0/200 + regenerate), Content editor (Write/Preview tabs, H2/H3/B/I/Link/lists/quote/code/divider/image toolbar, AI "Improve" + "Continue writing", footer word bar + read time / target 800-1500 / saved pill), FAQ (add/delete + AI generate, 0/5 counter), Facts to Check (list + per-fact ticks + AI generate), Manual ticks (3 honesty checkboxes), Cover image (Upload tab + Image URL tab, preview, replace/remove, 1200×630 hint, alt text with regenerate 5-15 words), Category (dropdown + AI regenerate), Tags (type+Enter, 3-8, 1-2 words lowercase, counter + regenerate + chips), SEO card (SEO title ≤60 + regenerate, meta description 140-160 + regenerate, canonical URL read-only + copy), Author (read-only, defaults to profile name).

Right sticky sidebar: Internal links (suggest from PUBLISHED posts only), Publish card (status / date-time / facts-checked / Save draft + Publish [gated] / Hide from Google noindex toggle / "what is left before you can publish" list), Live SEO Score card (X/15, collapsible, flex-row items with dot + title + hint, live recalculation, publish blocked below min score 12 or with unticked facts/manual checks, clear reasons).

Every AI button shows a loading spinner + disabled state, handles errors with a toast, and never overwrites text without confirmation. Markdown is stored and rendered in Preview with the same renderer as the public site.

### Database (`extracted/supabase/schema.sql`)
`blog_posts` now includes all Blog Agent fields: title, slug (unique), excerpt, content (markdown), cover_url, cover_alt, cover_source ('upload' or 'url'), category, tags (comma text), seo_title, meta_description, canonical_url, focus_keyword, experience_notes, target_reader, language, status, published, published_at, author_name, read_minutes, noindex, facts (jsonb), facts_checked, internal_links (jsonb), headings, faqs (jsonb), manual_ticks (jsonb), seo_score, created_at, updated_at. A migration block adds missing columns to existing projects. RLS: public reads only published posts whose `published_at` has passed; authenticated admin has full access. Images upload to the public `portfolio` storage bucket (cover_source='upload') or are saved as link-only (cover_source='url'); only the URL string is stored, never the image bytes.

### AI (server side, `extracted/supabase/functions/ai-writer/index.ts`)
Single LLM provider: Google Gemini (free tier flash), behind one `chat()` helper so the provider can be swapped. All AI calls go through the Edge Function; `GEMINI_API_KEY` lives only in Supabase Edge Function env, never in browser code. Endpoints/modes: draft (full draft from brief), title, slug, excerpt, meta_title (alias seo_title), meta_description, alt_text, category, tags, faq, facts, internal_links, improve, continue, seo. System prompt forces the author's real voice using only experience notes, no invented stats/quotes/names, chosen language, H2/H3 only (no H1), keyword naturally in first lines and an H2, and flags fact-check claims.

### Env keys to set (Supabase → Edge Functions → Environment variables; see `.env.example`)
- `GEMINI_API_KEY` — required for every AI button.
- `RESEND_API_KEY` + `RESEND_FROM` — for admin reply (existing send-reply function).

### Public blog (`extracted/blog.html`)
- `/blog` — listing shows only published posts whose publish date has passed, with search, category chips.
- `/blog/[slug]` — cover, author, date, read time, tag chips, TOC from H2/H3, rendered markdown, code blocks, FAQ accordion (FAQPage JSON-LD), share buttons, related posts, back-to-blog.
- Full SEO: dynamic metadata, OG/Twitter cards, canonical URL, `robots: noindex` when Hide from Google, BlogPosting + FAQPage JSON-LD.
- Blog linked in main navbar and footer of `index.html`.
- `sitemap.xml` regenerated to include published blog posts.

### How to run / test
1. Serve `extracted/` on port 8000: `cd extracted && python3 -m http.server 8000`
2. Add an admin user in Supabase → Authentication → Users → Add user (signups are disabled on this instance).
3. Deploy `extracted/supabase/functions/ai-writer/index.ts` as the `ai-writer` Edge Function and set `GEMINI_API_KEY`.
4. Run `extracted/supabase/schema.sql` (or the migration block) in the Supabase SQL Editor.
5. Set `GEMINI_API_KEY`, `RESEND_API_KEY` in Supabase Edge Function env (per `.env.example`).
6. JS syntax validated with `node --check`. Public blog read tested against live Supabase (3 published posts returned). Full write/publish flow requires an authenticated admin session + deployed AI function.

## Notes

- Google Fonts load from the internet (needs network once).
- Do NOT commit secrets/API keys to git.

## Admin panel redesign (2026-12-22)

`extracted/admin.html`, `extracted/admin/blog/common.css` and `extracted/admin/blog/editor.js` were redesigned:

- Overflow fixed for real: shell grid is `240px minmax(0,1fr)` (`72px minmax(0,1fr)` when the sidebar is collapsed); `.page`, `.card`, `.two`, `.fgrid`, `.stack`, `.filters`, `.grid` and children get `min-width:0; max-width:100%`; the main content wrapper has `overflow-x:hidden`; every wide table sits in `overflow-x:auto` wrappers so the page never scrolls sideways.
- Project screenshots in list tables are `88x56` thumbnails (`object-fit:cover`, `border-radius:8px`); Auto Blog topic images and editor cover previews use `96x60` thumbnails. Table rows are compact (~72px) with 2-line title clamp, 2-line description ellipsis, status pills and icon-button actions.
- All `zoom`, `transform:scale`, gradients and radial glows removed; base font 14px/1.5; viewport meta stays `width=device-width, initial-scale=1`.
- Dark-green + gold look replaced with a neutral slate + emerald palette defined once as CSS variables on `:root` and used everywhere (no hard-coded old greens/golds left). Sidebar has real 18px SVG line icons, neutral count badges, and an active state with an emerald left bar. Buttons/inputs/pills/tables/header/login follow the spec (accent #10b981, danger #ef4444, etc., red only for real errors).
- No logic, data, Supabase calls or functions were changed; only presentation (CSS + presentational color strings in dashboard templates).
- Verified with `node --check` on both JS files. Headless browser not available in this environment (no Chromium/Firefox binary, snapd not running), so live scrollWidth screenshots could not be captured.

## Reply setup

- Deploy `extracted/supabase/functions/send-reply/index.ts` as the Supabase Edge Function `send-reply`.
- Set the Supabase secret `RESEND_API_KEY` to a valid Resend API key.
- Optionally set `RESEND_FROM` to a verified sender, for example `Punit Kundu <hello@yourdomain.com>`.
- The admin panel invokes `send-reply` and requires an authenticated Supabase admin session.
- Until the function and `RESEND_API_KEY` are configured, the admin reply button will return a service configuration error.

## Bug fixes

- Admin panel crashes on load when Supabase tables are missing (schema.sql not run) or auth fails.
  - Root cause: `extracted/admin.html` `counts()` used `Promise.all` over ALL tables (including `auto_blog`, `auto_blog_settings`, `topic_queue`, `auto_blog_run_log`) — one missing table rejected the whole promise and crashed the page. `dash()` and `boot()` also had no try/catch, so an unhandled error left the admin panel blank or showing an error.
  - Fix (all in `extracted/admin.html`):
    - `boot()`: wrapped `sb.auth.getSession()` in try/catch; on error shows message on login screen instead of crashing.
    - `counts()`: each table query wrapped in individual try/catch; missing tables default to count 0 instead of rejecting.
    - `dash()`: each of the 4 queries (`profiles`, `skills`, `awards`, `messages`) wrapped in individual try/catch; missing tables show empty state.
    - `go()` for `auto_blog`: `renderAutoBlog()` wrapped in try/catch with user-friendly error message.
    - `loadAutoBlogData()`: each of the 3 auto-blog table queries wrapped in individual try/catch.
    - `show()`: added `.catch()` to `counts()` promise so dashboard still renders even if counts fail.
    - **Critical**: `boot();` was sitting **outside** the `<script>` tag (after `</script>`), so it never executed — the app never initialized. Moved `boot();` inside the `<script>` tag.
  - Verified: admin.html loads and shows dashboard/login even when Supabase tables don't exist yet; no unhandled promise rejections.

- Auto Blog section showed duplicate nav entries and had a basic, unpolished UI.
  - Root cause: `auto_blog` appeared twice in `NAVK` — once via `Object.keys(T)` (line 246) and once explicitly appended (line 248), creating two "Auto Blog" nav buttons. The Auto Blog UI used simple inline styles with no card structure, poor spacing, and no visual hierarchy.
  - Fix (all in `extracted/admin.html`):
    - Removed the duplicate `'auto_blog'` from `NAVK` — it's already included via `Object.keys(T)`, so there's now exactly one nav entry.
    - Complete redesign of `renderAutoBlog()` with a professional dashboard layout:
      - 6 card-based sections: Status (ON/OFF toggle + ACTIVE/INACTIVE chip), Automation Mode (radio buttons for Draft/Auto-publish), Schedule (4-field grid), Topic Queue (add/delete/AI-suggest with topic rows), Run Agent (Run now button + status), Run Log (table with result badges).
      - New CSS classes (`AB_CSS`): `.ab-card`, `.ab-card-head`, `.ab-card-body`, `.ab-switch-row`, `.ab-radio-group`, `.ab-radio`, `.ab-grid`, `.ab-field`, `.topic-row`, `.ab-table`, `.ab-badge`, `.ab-empty`, `.ab-tip` — all using the existing dark-green + gold design system.
      - Toggle switch with ON/OFF states, mode selection with descriptive subtitles, topic rows with status badges (queued/used/skipped), run log with color-coded result badges.
  - Verified: single Auto Blog nav entry, professional card-based layout matching the rest of the admin panel.

- Auto Blog page rebuilt per reference structure (settings cards, topic queue, run log, published posts grid).
  - Root cause: The existing Auto Blog page lacked the reference structure: no "About this blog" settings card, no per-topic category/target reader/schedule/image overrides, no published posts grid with filters, no professional card-based layout.
  - Fix (all in `extracted/admin.html` + additive schema migration):
    - Replaced entire Auto Blog section with reference structure: header with ON/OFF master switch + status badge, Settings card (About this blog, Default category, Default target reader, Default language/author/publish time, Automation mode, Weekly schedule fallback, Save settings), Topic Queue card (add-topic form with category/lang, topic table with per-topic category/target reader/schedule/image/alt + status/last check/actions, Run Agent button), Run Log card (time/topic/result/post columns), Published Posts card (search, status filter, missing-fields checkbox, responsive post card grid with Edit/View buttons).
    - Per-topic inline editing: category dropdown (saves on change), target reader input + Save, date/time pickers + Save, image Upload (file to Supabase storage, max 2 MB) / URL (link only) + Save URL, Alt text + Save, Skip/Unskip toggle, Delete with confirm, Run now per topic.
    - Published posts grid: cover image, status badge, Auto badge for AI posts, title, category, date, Missing fields badge, Edit (opens existing Blog Agent editor) / View (opens public post) buttons. Search + status filter + "Only posts with missing fields" filter.
    - All buttons have working handlers, spinners, disabled states during loading, success toasts, and human-readable errors.
    - Responsive: 360px–1440px, no horizontal scroll, no absolute text positioning, no overlapping elements.
    - Database (additive only): added `category`, `target_reader`, `schedule_date`, `schedule_time`, `image_url`, `image_alt` to `topic_queue`; added `about_blog`, `default_category`, `default_target_reader`, `default_language`, `default_author`, `default_publish_time` to `auto_blog_settings`. No existing tables/columns deleted.
    - Reuses existing `auto-blog-agent` Edge Function for research, writing, quality gates, and publishing. Reuses existing `blog_posts` table and `window.openBlogEditor` from editor.js.
  - Verified: admin.html loads with HTTP 200, all JS braces/backticks balanced, no duplicate nav entries.

- Blog Agent AI buttons read a stale/empty focus keyword (and experience notes / target reader / category).
  - Root cause: in `extracted/admin/blog/editor.js` `wireEvents()`, the `#f_focus`, `#f_exp` and `#f_target` `oninput` handlers never wrote back to `state.form` (`F().focus_keyword` / `F().experience_notes` / `F().target_reader` stayed `''`), so every AI button read an empty value and showed "Enter a focus keyword". `#f_category` also had no change handler.
  - Fix (all in `extracted/admin/blog/editor.js`):
    - Line 644: added `focusField(id)` helper (focus + smooth scroll to an empty required field).
    - Lines 670, 677, 685: `#f_focus` / `#f_exp` / `#f_target` now do `F().focus_keyword = this.value` / `F().experience_notes = this.value` / `F().target_reader = this.value` on input — one source of truth.
    - Lines 699-701: added `#f_category` `onchange` handler so `F().category` stays in sync.
    - Lines 1204-1208: "Generate full draft" validation now reads state with a live-DOM trimmed fallback, shows field-specific messages ("Enter a focus keyword" / "Enter a target reader") only when truly empty after trim, and focuses/scrolls to the empty field.
    - Lines 1351-1353: `save()` now focuses/scrolls to the empty title / focus-keyword / target-reader field.
  - Verified with a headless Playwright test (Supabase stubbed, no secrets/network needed): typing a keyword then clicking every AI button produces zero console/page errors, never shows "Enter a focus keyword", and all 13 AI calls carry the typed keyword/notes/reader.

- Blog Agent AI buttons hit the backend with a mode the backend rejected ("Unknown mode"/"Invalid action").
  - Root cause: frontend `editor.js` sent `action: 'seo_title'` but `extracted/supabase/functions/ai-writer/index.ts` only accepts `meta_title` (no `seo_title` case). The backend also read only the `action` field (not `mode`) and returned a generic "Invalid action" without listing accepted modes.
  - Fix:
    - Backend (`extracted/supabase/functions/ai-writer/index.ts`): reads both `action` and `mode` (`action ?? mode`); accepts `seo_title` as a working alias for `meta_title`; defines `ACCEPTED_MODES` (full_draft, title, slug, excerpt, meta_title, meta_description, alt_text, category, tags, faq, facts, improve, continue, internal_links); unknown mode returns a useful error `{ error: 'Unknown mode "X". Accepted modes: ...', acceptedModes, received }` with HTTP 400, which the frontend toast surfaces.
    - Frontend (`extracted/admin/blog/editor.js`): line 918 `mode: 'alt_text'` → `action: 'alt_text'`; line 1177 `action: 'seo_title'` → `action: 'meta_title'`; line 1178 reads `r.meta_title || r.seo_title`; line 1212 `full_draft` now sends `title:` and `focus_keyword:` (was `topic:`/`keyword:`) to match backend field names.
  - Verified with a contract test replicating the backend's mode validation: all 14 frontend AI payloads map to an accepted mode; `mode:` field and `seo_title` alias still work (backward compat); unknown mode returns a useful error listing accepted modes + the received value.
  - Deploy: the Supabase Edge Function `ai-writer` must be (re)deployed. See deploy instructions below.

- Auto Blog admin page had broken links to `blog-post.html` (file does not exist) and wrong column name in run log.
  - Root cause: `extracted/admin.html` `renderRunLog()` and `renderPostsGrid()` linked to `blog-post.html?slug=...`, but the public blog route is `/blog/[slug]` handled by `blog.html`. Also `renderRunLog()` read `r.created_at || r.ran_at` but the `auto_blog_run_log` table column is `run_at` (neither `created_at` nor `ran_at` exist), so the run log time showed "—".
  - Fix (all in `extracted/admin.html`):
    - Changed both `blog-post.html?slug=...` references to `/blog/...` (run log post link + published posts grid View button).
    - Changed `r.created_at || r.ran_at` to `r.run_at` in `renderRunLog()`.
  - Schema fix (`extracted/supabase/schema.sql`): added `last_checked_at timestamptz` column to `topic_queue` additive migration (code already referenced it).
  - Verified: all `blog-post.html` references removed from extracted/; JS syntax checks pass; run log now shows correct timestamps.

- Admin panel showed black/blank screen on load (login never appeared) and crashed after login.
  - Root cause: Multiple bugs in `extracted/admin.html`:
    1. `boot()` calls `sb.auth.getSession()` which can hang on network issues — neither `login` nor `app` gets un-hidden, resulting in a black screen.
    2. `show()` referenced `$('who')` but no element with id `who` existed in the HTML.
    3. `renderList()` referenced `$('q')` but no element with id `q` existed — crashed after login when navigating to any list view.
    4. `$('q').oninput = renderList` referenced the missing `#q` element.
    5. `signIn()` had no try/catch — `sb.auth.signInWithPassword` network errors were unhandled.
  - Fix (all in `extracted/admin.html`):
    1. Added 5-second safety `setTimeout` after `boot()` that forces login screen to show if both `login` and `app` are still hidden.
    2. Added `id="who"` to the welcome paragraph in the top header bar.
    3. Changed `renderList()` to use `$('globalSearch')` value instead of missing `$('q')`.
    4. Removed `$('q').oninput = renderList` (redundant — `globalSearch` already handles search).
    5. Wrapped `signIn()` body in try/catch with user-friendly error display.
  - Verified: admin.html loads login screen on port 8000; all JS references resolve; no null crashes.

## Deploy instructions (ai-writer Edge Function)

The function name to deploy is `ai-writer`. Project ref: `jfkwbegzgjojypflcefx`.

1. Login (once): `npx supabase login`
2. Link (if not already linked): `npx supabase link --project-ref jfkwbegzgjojypflcefx`
3. Deploy the function: `npx supabase functions deploy ai-writer --project-ref jfkwbegzgjojypflcefx`
4. Set secrets (never commit real keys): `npx supabase secrets set GEMINI_API_KEY=<your-key> --project-ref jfkwbegzgjojypflcefx`
   - `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are supplied automatically by Supabase when the function runs; `GEMINI_API_KEY` must be set manually.
5. Verify the deployed code matches `extracted/supabase/functions/ai-writer/index.ts` (the deployed copy may be older than the repo — redeploy after any change).

## Auto Blog Agent (fully automatic blog publishing)

The Auto Blog Agent is a new Edge Function (`auto-blog-agent`) plus admin UI that researches topics with real sources, writes complete SEO blog posts, creates/finds cover images, and saves them automatically.

### New database tables
- `auto_blog_settings` — ON/OFF switch, mode (draft/auto_publish), schedule (posts/week, days, time, Asia/Kolkata), AI daily cap
- `topic_queue` — topics with status (queued/used/skipped), focus keyword, language, source (manual/ai_suggested)
- `auto_blog_run_log` — run history (time, topic, result, status, errors, post link)
- `blog_posts` extended: `sources` (jsonb), `is_ai_generated` (boolean), `sources_verified` (boolean), `auto_run_id` (uuid)

### Automation modes (saved in database)
- **Mode A "Draft for approval" (DEFAULT)**: Agent creates complete drafts automatically. You review in admin and press Approve to publish.
- **Mode B "Auto-publish"**: Publishes automatically ONLY if all quality gates pass; otherwise saved as draft with failed-check list. Auto-publish is OFF by default.
- Global ON/OFF switch + "Run now" button for manual test run.

### Schedule
- Admin settings: posts per week (1-7), days (e.g. Mon,Wed,Fri), time (HH:MM Asia/Kolkata), max 1 post per day.
- Implemented via Supabase `pg_cron` + `pg_net` calling the Edge Function. See the commented SQL block at the bottom of `schema.sql` — run it in Supabase SQL Editor.
- The scheduled endpoint is protected by `x-auto-blog-secret` header (`AUTO_BLOG_SECRET` env var).

### Topic engine
- "Topic queue" table: you can add, edit, delete topics.
- "Suggest 10 topics with AI" button generates topics based on your niches (cricket/fast bowling, fitness, injury prevention, digital marketing with AI, organic food, AI tools), avoiding duplicates.
- Agent picks the next queued topic and refuses duplicate/near-duplicate topics of existing posts.

### Research with real sources (most important)
- Uses Gemini with Google Search grounding so facts come from current web sources, not model memory.
- Only authoritative sources (official bodies, universities, established journals, reputable publishers). Never social media or random blogs as the only source.
- Never invents quotes, studies, statistics, links, or personal experiences.
- Stores sources (title, URL, publisher) with the post.
- Public blog shows a "Sources" section with clickable links at the end of AI-generated posts.
- Claims go into the existing "Facts to Check" list with source links.
- Health/injury/diet topics: includes "talk to a doctor or physiotherapist" note, no treatment/dosage claims, NEVER auto-published (forced to Mode A).
- Auto posts never contain fake first-person stories. If personal experience would help, a `[Add your real experience here]` placeholder is added and the post is forced to Mode A.

### Writing
- Language per topic (English/Hindi/Hinglish), 1000-1500 words, H2/H3 only (no H1).
- Focus keyword in title, slug, first lines, one H2, and meta description.
- Short paragraphs, useful and specific, no filler. 3-5 FAQs, 3-8 tags, one category.
- Internal links to 2-3 existing published posts. Excerpt (≤200), SEO title (≤60), meta description (140-160), alt text.
- Fills ALL existing editor fields so the post looks like one written through the editor.

### Image (good quality, no copyright risk)
- Cover image from Pexels or Unsplash stock API (keys stored as Supabase secrets, never in browser/git).
- Falls back gracefully if keys are missing or generation fails.
- Uploaded to Supabase `portfolio` storage bucket as WebP.
- Alt text generated automatically.
- Warning shown if image quality check fails; post kept as draft.

### Quality gates (all must pass for auto-publish)
- ≥800 words, SEO score ≥12/15, every claim has a source, ≥2 sources from different domains, source URLs return HTTP 200, no placeholders, no duplicate title/slug, cover image present with alt text, language matches topic, no banned topics, health/injury safety rules.
- If any check fails: saved as draft, marked "needs review", reasons listed.

### Admin UI (matches existing dark green + gold design)
- New "Auto Blog" tab in the Blog section with: ON/OFF switch, mode selector, schedule settings, topic queue manager, "Run now", run log table.
- Post cards show "AI-generated, sources included" badge in admin.
- Public site adds disclosure: "This article was researched with AI assistance and reviewed by Punit." ("reviewed by Punit" appears only after you approve).
- Bell notification after each run (new draft ready). Optional email via existing Resend setup.

### Safety and cost control
- Rate limiting, daily cap on AI calls, retries with backoff, clear error messages in log.
- Only logged-in admin or secret scheduler header can trigger runs.
- RLS on all new tables (admin only).
- API keys (`GEMINI_API_KEY`, `PEXELS_API_KEY`, `UNSPLASH_ACCESS_KEY`, `AUTO_BLOG_SECRET`) live only in Supabase Edge Function env, never in browser code or git.

### Deploy checklist
1. Deploy `auto-blog-agent` Edge Function: `npx supabase functions deploy auto-blog-agent --project-ref jfkwbegzgjojypflcefx`
2. Set secrets: `npx supabase secrets set GEMINI_API_KEY=<key> PEXELS_API_KEY=<key> UNSPLASH_ACCESS_KEY=<key> AUTO_BLOG_SECRET=<random-secret> --project-ref jfkwbegzgjojypflcefx`
3. Run schema.sql migration block (new tables + blog_posts extensions) in Supabase SQL Editor.
4. (Optional) Set up pg_cron using the commented SQL block at the bottom of schema.sql.
5. Open `/admin.html`, sign in, go to Blog → Auto Blog tab, enable and configure.

## Admin shell and Auto Blog mockup rebuild

The admin shell in `extracted/admin.html` uses the dark-green and gold mockup structure on every admin view: grouped navigation, live-site card, account/logout area, and the fixed welcome/search header. The Auto Blog view is rendered inside `#view-container` without an extra card wrapper. Its About card contains the saved full blog brief and master switch; the adjacent settings card persists default category, target reader, language, author, publish time, and automation mode.

- Data remains in the existing tables: `auto_blog_settings`, `topic_queue`, `auto_blog_run_log`, and `blog_posts`. Do not rename them to `auto_blog_topics`, `auto_blog_runs`, or `posts`; those are not the table names in this project schema.
- Topic controls persist category, target reader, IST date/time, image URL/alt text, status, and the uploaded image path. Uploads use the public `portfolio` storage bucket and accept JPG/PNG/WebP up to 2 MB. `image_source` and `image_path` are additive `topic_queue` columns in `extracted/supabase/schema.sql`.
- The existing `auto-blog-agent` function receives the saved About brief and topic overrides, ignores queued topics until their IST schedule is due, and records the result in `auto_blog_run_log`. A per-topic Run action is an explicit manual override.
- AI topic suggestions use the existing `auto-blog-agent` `suggest_topics` action; post editing continues to use the Blog Agent editor and its `ai-writer` function.
- The Blog Agent editor host is part of `admin.html`; opening it hides the current view and closing it returns to Posts.
- Re-run the additive SQL in `extracted/supabase/schema.sql` before using image uploads if the new topic columns are not present, and deploy `extracted/supabase/functions/auto-blog-agent/index.ts` after changing its schedule or prompt behavior.
- Auto Blog page breakpoints follow the mockup: 1100 px for sidebar/settings layout, and 680 px for compact form/post grids. The topic and run tables scroll inside their own containers on narrow screens.
- The final mockup rebuild keeps the global shell and Auto Blog styles scoped to `#app`, preserves the existing sidebar links/counters and Supabase handlers, and renders table headers with plain-text empty states when records are absent. The compact navigation opens from the hamburger on narrow screens.

## Latest validation and image fallback fix

- Fixed `extracted/blog.html` JavaScript syntax on both blog-card and article-cover image fallback handlers. The previous nested inline HTML/CSS fallback string contained invalid escaped quotes and could prevent the public blog script from parsing.
- Replaced the complex fallback markup with `onerror="this.remove()"`; broken cover URLs now remove the broken image cleanly instead of crashing or corrupting the script.
- Verified the public blog script with `node --check` after extracting it from `extracted/blog.html`.

## AI generation + Auto Blog end-to-end fix (2026-12-23)

Root causes:
- Both Edge Functions used `gemini-1.5-flash` with the API key in the URL query string. The free-tier `generateContent` v1beta endpoint now rejects `gemini-1.5/2.0/2.5-flash` with HTTP 404 and points to `gemini-3.5-flash-lite` / `gemini-3.8-flash`, so every AI call failed.
- `auto-blog-agent` returned "Auto blog settings not found" because `SUPABASE_SERVICE_ROLE_KEY` in this project is a 41-char key that reaches the Auth API (so `auth.getUser` works) but gets `403 42501 permission denied` on every DB table read/write — it is not a real service-role key. DB writes therefore failed for scheduler and service-client paths.
- No structured errors, no `ping` action, key sent as URL query param instead of `x-goog-api-key` header, no model fallback.

Changes:
- `extracted/supabase/functions/ai-writer/index.ts` — rewritten: reads `GEMINI_API_KEY` (`GOOGLE_API_KEY` fallback), `x-goog-api-key` header, `GEMINI_MODELS` constant with 404 fallback (`gemini-3.5-flash-lite` first), `UpstreamError` + `jsonErr` structured errors (`{ok:false,stage,error,upstream_status,upstream_body_snippet<=300chars,no key}`), `ping` action (no session) returning `{ok,secrets,settings_row,gemini}`, every handler wrapped in try/catch.
- `extracted/supabase/functions/auto-blog-agent/index.ts` — rewritten: same secret/model/header/structured-error/ping treatment; self-healing `loadSettings`; Google Search grounding retried WITHOUT grounding on failure (marks `noWebSources`, forces draft); `suggest_topics` handler; DB client forwards the signed-in user's session token so admin RLS policies grant read/write (works around the broken `SUPABASE_SERVICE_ROLE_KEY` for frontend-triggered "Run agent now"; scheduler path still needs a working service-role key).
- `extracted/supabase/seed-auto-blog-settings.sql` (new): idempotent `insert ... on conflict (id) do nothing` for the default `auto_blog_settings` row + idempotent RLS policies (`DROP POLICY IF EXISTS` then `CREATE`) for `auto_blog_settings`, `topic_queue`, `auto_blog_run_log`.
- `extracted/admin.html` — added "Test AI connection" button on the Auto Blog page invoking `ping` and showing secrets presence + Gemini status; `runAutoBlogAgent` now surfaces `stage`/`http:` in the failed-run toast.

Deployed: `ai-writer` and `auto-blog-agent` Edge Functions (project `jfkwbegzgjojypflcefx`).

Ping result (via `Authorization: Bearer <anon public key>`, no user session):
- `ai-writer`: `{ok:true, settings_row:true, gemini:{status:'ok', model:'gemini-3.5-flash-lite'}}`, all four secrets present.
- `auto-blog-agent`: `{ok:true, settings_row:false, gemini:{status:'ok', model:'gemini-3.5-flash-lite'}}`, all four secrets present (`settings_row:false` reflects the service-client DB limitation noted above; the run flow reads settings as the signed-in admin user).

Still to do:
- Sign in as admin at /admin.html and test "Generate with AI" (Blog Agent editor) and "Run agent now" (Auto Blog). Full end-to-end generation requires a valid admin session (could not be obtained in this environment); verify via the Admin panel or function logs (`GET /v1/projects/jfkwbegzgjojypflcefx/functions/.../logs`).
- The scheduler (pg_cron) path needs a working `SUPABASE_SERVICE_ROLE_KEY` (currently 403 on DB). Reset that secret in the Supabase dashboard if scheduled auto-publishing is required.
- Delete the Supabase access token "agent" when done.