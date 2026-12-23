-- Seed default auto_blog_settings row (idempotent).
-- Safe to re-run: uses ON CONFLICT (id) DO NOTHING, never overwrites existing values.
-- The auto-blog-agent Edge Function also self-heals: if the row is missing it creates it
-- with the service-role client before running.

insert into auto_blog_settings (
  id,
  enabled,
  mode,
  posts_per_week,
  schedule_days,
  schedule_time,
  timezone,
  max_posts_per_day,
  ai_daily_cap,
  about_blog,
  default_category,
  default_target_reader,
  default_language,
  default_author,
  default_publish_time,
  updated_at
)
values (
  1,
  false,
  'draft',
  2,
  'Mon,Wed,Fri',
  '09:00',
  'Asia/Kolkata',
  1,
  10,
  'I''m Punit Kundu, a fast bowler from Haryana, founder of Kundu Naturals and an AI developer. This blog shares practical, beginner-friendly ideas on cricket and fast bowling training, digital marketing with AI, organic food and AI tools. Posts are researched with AI assistance and checked by me.',
  'crk',
  'Beginners and students',
  'English',
  'Punit Kundu',
  '09:00',
  now()
)
on conflict (id) do nothing;

-- Idempotent RLS policies for the Auto Blog tables (logged-in admin read/write).
-- Re-run safely: drops the policy if it already exists, then recreates it.
do $$
begin
  if exists (select 1 from pg_policies where schemaname='public' and tablename='auto_blog_settings' and policyname='Admin all auto_blog_settings') then
    drop policy "Admin all auto_blog_settings" on auto_blog_settings;
  end if;
  create policy "Admin all auto_blog_settings" on auto_blog_settings
    for all using (auth.uid() is not null);
end $$;

do $$
begin
  if exists (select 1 from pg_policies where schemaname='public' and tablename='topic_queue' and policyname='Admin all topic_queue') then
    drop policy "Admin all topic_queue" on topic_queue;
  end if;
  create policy "Admin all topic_queue" on topic_queue
    for all using (auth.uid() is not null);
end $$;

do $$
begin
  if exists (select 1 from pg_policies where schemaname='public' and tablename='auto_blog_run_log' and policyname='Admin all auto_blog_run_log') then
    drop policy "Admin all auto_blog_run_log" on auto_blog_run_log;
  end if;
  create policy "Admin all auto_blog_run_log" on auto_blog_run_log
    for all using (auth.uid() is not null);
end $$;

-- Ensure RLS is enabled on the three tables.
alter table auto_blog_settings enable row level security;
alter table topic_queue enable row level security;
alter table auto_blog_run_log enable row level security;
