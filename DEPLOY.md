# Deploy Checklist — Punit Kundu Portfolio + Auto Blog

All code fixes are complete. Remaining steps require your Supabase credentials and API keys. Run these in order.

## Prerequisites

- Supabase CLI installed (`npx supabase --version` → 3.6.0 ✓)
- A Supabase project at https://supabase.com (project ref: `jfkwbegzgjojypflcefx`)
- API keys: Gemini, (optional) Pexels, (optional) Unsplash, (optional) Resend

---

## Step 1: Login to Supabase

```bash
cd /workspaces/Punit-portfolio
npx supabase login
```

This opens a browser to get your access token.

## Step 2: Link the project

```bash
npx supabase link --project-ref jfkwbegzgjojypflcefx
```

## Step 3: Run the database schema

Open **Supabase Dashboard → SQL Editor**, paste the entire contents of:

```
extracted/supabase/schema.sql
```

and click **Run**. This creates:
- `profiles`, `projects`, `skills`, `awards`, `experience`, `services`, `testimonials`
- `blog_posts` (with all 25+ Blog Agent fields + Auto Blog extensions)
- `auto_blog_settings`, `topic_queue`, `auto_blog_run_log`
- `messages`
- RLS policies, default data, seed topics

> This is idempotent (`create table if not exists`, `add column if not exists`, `on conflict do nothing`) — safe to re-run.

## Step 4: Set Edge Function secrets

```bash
# Required for AI writing
npx supabase secrets set GEMINI_API_KEY=<your-gemini-api-key> --project-ref jfkwbegzgjojypflcefx

# Optional: cover images for Auto Blog (falls back gracefully if missing)
npx supabase secrets set PEXELS_API_KEY=<your-pexels-key> --project-ref jfkwbegzgjojypflcefx
npx supabase secrets set UNSPLASH_ACCESS_KEY=<your-unsplash-key> --project-ref jfkwbegzgjojypflcefx

# Required for Auto Blog scheduler (pg_cron calls this)
npx supabase secrets set AUTO_BLOG_SECRET=<any-random-secret-string> --project-ref jfkwbegzgjojypflcefx

# Required for admin email replies
npx supabase secrets set RESEND_API_KEY=<your-resend-key> --project-ref jfkwbegzgjojypflcefx
npx supabase secrets set RESEND_FROM="Punit Kundu <hello@yourdomain.com>" --project-ref jfkwbegzgjojypflcefx
```

> `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are supplied automatically by Supabase at runtime — do not set them manually.

## Step 5: Deploy Edge Functions

```bash
npx supabase functions deploy ai-writer --project-ref jfkwbegzgjojypflcefx
npx supabase functions deploy auto-blog-agent --project-ref jfkwbegzgjojypflcefx
npx supabase functions deploy send-reply --project-ref jfkwbegzgjojypflcefx
```

## Step 6: (Optional) Set up scheduled Auto Blog via pg_cron

Open **Supabase Dashboard → SQL Editor** and run the commented block at the bottom of:

```
extracted/supabase/schema.sql
```

This schedules the `auto-blog-agent` function every weekday at 09:00 IST. You need to:
- Enable `pg_cron` and `pg_net` extensions (uncomment the first two lines)
- Replace `<YOUR_PROJECT_REF>` with `jfkwbegzgjojypflcefx`
- Replace `<YOUR_AUTO_BLOG_SECRET>` with the same value you set in Step 4

## Step 7: Create an admin user

**Supabase Dashboard → Authentication → Users → Add user**
- Email: your admin email
- Password: set a secure password
- Email confirm: ✓ (auto-confirmed)

## Step 8: Configure supabase-config.js (if needed)

`extracted/js/supabase-config.js` already has the project URL and anon key filled in. Verify they match your project:

```js
window.SUPABASE_URL = 'https://jfkwbegzgjojypflcefx.supabase.co';
window.SUPABASE_ANON_KEY = '...';
```

## Step 9: Test

1. Start the local server:
   ```bash
   sudo python3 -m http.server 80 --directory /workspaces/Punit-portfolio/extracted
   ```
2. Open `https://<codespaces-url>/admin.html`
3. Sign in with your admin user
4. Go to **Blog → Posts** → click "+ New post" to test the Blog Agent editor
5. Go to **Blog → Auto Blog** → configure settings, add topics, click "Run agent now"

---

## What's already done (code-level)

| Fix | File | Status |
|-----|------|--------|
| Broken `blog-post.html` links → `/blog/` | `extracted/admin.html` | ✅ |
| Run log timestamp column (`run_at` not `created_at`) | `extracted/admin.html` | ✅ |
| Run log query ordering (`run_at` not `created_at`) | `extracted/admin.html` | ✅ |
| `suggest_topics` missing `system`/`user` prompts | `extracted/admin.html` | ✅ |
| `last_checked_at` column missing from schema | `extracted/supabase/schema.sql` | ✅ |
| JS syntax validation | `editor.js`, `extras.js`, `supabase-config.js` | ✅ |
| AGENTS.md documentation updated | `AGENTS.md` | ✅ |

---

## Support

If any step fails, check:
1. Supabase Dashboard → Edge Functions → Logs for function errors
2. Supabase Dashboard → SQL Editor for schema errors
3. Browser console (F12) for frontend errors
