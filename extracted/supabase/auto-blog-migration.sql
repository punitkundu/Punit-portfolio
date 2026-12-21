-- ============================================================
-- Auto Blog Agent Migration
-- Safe to run multiple times on an existing Supabase database.
-- Only adds Auto Blog tables, columns, policies, indexes, seeds,
-- storage bucket/policies for topic images, and cron schedule.
-- Does NOT modify or delete any existing tables or data.
-- ============================================================

-- ------------------------------------------------------------------
-- 1. auto_blog_settings table (automation mode, schedule, global switch)
-- ------------------------------------------------------------------
create table if not exists auto_blog_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean default false,
  mode text default 'draft' check (mode in ('draft','auto_publish')),
  posts_per_week int default 2 check (posts_per_week >= 1 and posts_per_week <= 7),
  schedule_days text default 'Mon,Wed,Fri',
  schedule_time text default '09:00',
  timezone text default 'Asia/Kolkata',
  max_posts_per_day int default 1 check (max_posts_per_day >= 1 and max_posts_per_day <= 1),
  ai_daily_cap int default 10 check (ai_daily_cap >= 1 and ai_daily_cap <= 50),
  updated_at timestamptz default now()
);

-- Additive migration: Auto Blog settings fields (re-run safely)
alter table auto_blog_settings add column if not exists about_blog text default 'I''m Punit Kundu, a fast bowler from Haryana, founder of Kundu Naturals and an AI developer. This blog shares practical, beginner-friendly ideas on cricket and fast bowling training, digital marketing with AI, organic food and AI tools. Posts are researched with AI assistance and checked by me.';
alter table auto_blog_settings add column if not exists default_category text default 'crk';
alter table auto_blog_settings add column if not exists default_target_reader text default 'Beginners and students';
alter table auto_blog_settings add column if not exists default_language text default 'English';
alter table auto_blog_settings add column if not exists default_author text default 'Punit Kundu';
alter table auto_blog_settings add column if not exists default_publish_time text default '09:00';

-- ------------------------------------------------------------------
-- 2. topic_queue table (topics with status, focus keyword, language)
-- ------------------------------------------------------------------
create table if not exists topic_queue (
  id uuid default gen_random_uuid() primary key,
  topic text not null,
  focus_keyword text not null,
  language text default 'English' check (language in ('English','Hindi','Hinglish')),
  status text default 'queued' check (status in ('queued','used','skipped')),
  source text default 'manual',
  created_at timestamptz default now(),
  used_at timestamptz,
  used_for_post_id uuid,
  reason text
);

-- Additive migration: per-topic overrides (re-run safely)
alter table topic_queue add column if not exists category text default 'crk';
alter table topic_queue add column if not exists target_reader text;
alter table topic_queue add column if not exists schedule_date date;
alter table topic_queue add column if not exists schedule_time text;
alter table topic_queue add column if not exists image_url text;
alter table topic_queue add column if not exists image_source text;
alter table topic_queue add column if not exists image_path text;
alter table topic_queue add column if not exists image_alt text;
alter table topic_queue add column if not exists last_checked_at timestamptz;

-- ------------------------------------------------------------------
-- 3. auto_blog_run_log table (run history)
-- ------------------------------------------------------------------
create table if not exists auto_blog_run_log (
  id uuid default gen_random_uuid() primary key,
  run_at timestamptz default now(),
  topic text,
  focus_keyword text,
  result text check (result in ('success','draft_saved','failed','skipped')),
  status text,
  errors text,
  post_id uuid,
  post_slug text,
  ai_calls int default 0
);

-- ------------------------------------------------------------------
-- 4. Extend blog_posts with Auto Blog fields
-- ------------------------------------------------------------------
alter table blog_posts add column if not exists sources jsonb default '[]';
alter table blog_posts add column if not exists is_ai_generated boolean default false;
alter table blog_posts add column if not exists sources_verified boolean default false;
alter table blog_posts add column if not exists auto_run_id uuid;

-- ------------------------------------------------------------------
-- 5. Row Level Security for Auto Blog tables (admin only)
-- ------------------------------------------------------------------
alter table auto_blog_settings enable row level security;
alter table topic_queue enable row level security;
alter table auto_blog_run_log enable row level security;

drop policy if exists "Admin all auto_blog_settings" on auto_blog_settings;
create policy "Admin all auto_blog_settings" on auto_blog_settings
  for all using (auth.uid() is not null);

drop policy if exists "Admin all topic_queue" on topic_queue;
create policy "Admin all topic_queue" on topic_queue
  for all using (auth.uid() is not null);

drop policy if exists "Admin all auto_blog_run_log" on auto_blog_run_log;
create policy "Admin all auto_blog_run_log" on auto_blog_run_log
  for all using (auth.uid() is not null);

-- ------------------------------------------------------------------
-- 6. Seed default auto_blog_settings and topics (idempotent)
-- ------------------------------------------------------------------
insert into auto_blog_settings (enabled, mode, posts_per_week, schedule_days, schedule_time, timezone, max_posts_per_day, ai_daily_cap)
values (false, 'draft', 2, 'Mon,Wed,Fri', '09:00', 'Asia/Kolkata', 1, 10)
on conflict do nothing;

insert into topic_queue (topic, focus_keyword, language, status, source) values
  ('Fast bowling fitness routine for pace bowlers', 'fast bowling fitness', 'English', 'queued', 'manual'),
  ('Injury prevention basics for cricket bowlers', 'bowling injury prevention', 'English', 'queued', 'manual'),
  ('Digital marketing with AI for small businesses', 'AI digital marketing', 'Hinglish', 'queued', 'manual'),
  ('Organic food benefits for athletes', 'organic food athletes', 'Hindi', 'queued', 'manual'),
  ('Best AI tools for video editing in 2026', 'AI video editing tools', 'English', 'queued', 'manual')
on conflict do nothing;

-- ------------------------------------------------------------------
-- 7. Indexes for Auto Blog tables
-- ------------------------------------------------------------------
create index if not exists idx_topic_queue_status on topic_queue(status);
create index if not exists idx_topic_queue_source on topic_queue(source);
create index if not exists idx_topic_queue_last_checked_at on topic_queue(last_checked_at);
create index if not exists idx_auto_blog_run_log_run_at on auto_blog_run_log(run_at);
create index if not exists idx_auto_blog_run_log_result on auto_blog_run_log(result);
create index if not exists idx_blog_posts_is_ai_generated on blog_posts(is_ai_generated);
create index if not exists idx_blog_posts_auto_run_id on blog_posts(auto_run_id);

-- ------------------------------------------------------------------
-- 8. Storage bucket and policies for topic images (portfolio bucket)
-- ------------------------------------------------------------------
insert into storage.buckets (name, public)
values ('portfolio', true)
on conflict (name) do nothing;

drop policy if exists "Public read portfolio objects" on storage.objects;
create policy "Public read portfolio objects" on storage.objects
  for select using (bucket_id = 'portfolio');

drop policy if exists "Admin insert portfolio objects" on storage.objects;
create policy "Admin insert portfolio objects" on storage.objects
  for insert with check (bucket_id = 'portfolio' and auth.uid() is not null);

drop policy if exists "Admin update portfolio objects" on storage.objects;
create policy "Admin update portfolio objects" on storage.objects
  for update using (bucket_id = 'portfolio' and auth.uid() is not null);

drop policy if exists "Admin delete portfolio objects" on storage.objects;
create policy "Admin delete portfolio objects" on storage.objects
  for delete using (bucket_id = 'portfolio' and auth.uid() is not null);

-- ------------------------------------------------------------------
-- 9. Scheduled Auto Blog (pg_cron + pg_net)
-- ------------------------------------------------------------------
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'auto-blog-agent-daily') then
    perform cron.schedule(
      'auto-blog-agent-daily',
      '30 3 * * 1-5',
      $$
      select net.http_post(
        url := 'https://jfkwbegzgjojypflcefx.supabase.co/functions/v1/auto-blog-agent',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-auto-blog-secret', '<YOUR_AUTO_BLOG_SECRET>'
        ),
        body := jsonb_build_object('force_run', true)
      ) as request_id;
      $$
    );
  end if;
end $$;