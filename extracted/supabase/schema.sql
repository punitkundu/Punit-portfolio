-- Punit Kundu Portfolio — Supabase schema
-- Run this in the Supabase SQL Editor, then copy your project URL + anon key into js/supabase-config.js

-- Profiles (singleton content block)
create table if not exists profiles (
  id uuid default gen_random_uuid() primary key,
  name text,
  role text,
  from_location text,
  company text,
  program text,
  institution text,
  interests text,
  email text,
  updated_at timestamptz default now()
);

-- Projects (Highlights section)
create table if not exists projects (
  id uuid default gen_random_uuid() primary key,
  title text not null,
  category text,
  description text,
  image_url text,
  link_url text,
  display_order int default 0,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Skills / AI Toolkit (Capabilities + Skill cloud)
create table if not exists skills (
  id uuid default gen_random_uuid() primary key,
  name text not null,
  category text check (category in ('crk','ai','dev','mk','bz')),
  size int default 20,
  color text,
  created_at timestamptz default now()
);

-- Awards & Caps (Scoreboard)
create table if not exists awards (
  id uuid default gen_random_uuid() primary key,
  title text not null,
  level text,
  description text,
  display_order int default 0,
  created_at timestamptz default now()
);

-- Experience / Innings (Timeline)
create table if not exists experience (
  id uuid default gen_random_uuid() primary key,
  title text not null,
  description text,
  ball_color text default 'red',
  display_order int default 0,
  created_at timestamptz default now()
);

-- Services (What I do section)
create table if not exists services (
  id uuid default gen_random_uuid() primary key,
  title text not null,
  description text,
  display_order int default 0,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Testimonials (What people say section)
create table if not exists testimonials (
  id uuid default gen_random_uuid() primary key,
  name text not null,
  role text,
  quote text not null,
  display_order int default 0,
  created_at timestamptz default now()
);

-- Blog posts (Blog section + Blog Agent fields guide)
-- All 25 fields from extracted/Blog_Agent_Fields_Guide.docx are stored here.
-- Images are NOT stored in the database; only the image URL is saved (see Part 4 of the guide).
-- faqs / facts / internal_links are stored as JSON arrays (only the URL is saved for images, never the image itself).
-- manual_ticks stores the manual honesty checkboxes as a JSON object. noindex hides the post from search engines.
-- seo_score caches the live Blog Agent SEO score (0-15).
create table if not exists blog_posts (
  id uuid default gen_random_uuid() primary key,
  title text not null,
  slug text not null unique,
  focus_keyword text,
  seo_title text,
  meta_description text,
  excerpt text,
  content text,
  category text,
  tags text,
  cover_url text,
  cover_alt text,
  cover_source text default 'upload' check (cover_source in ('upload','url')),
  experience_notes text,
  target_reader text,
  language text default 'English',
  status text default 'draft' check (status in ('draft','scheduled','published')),
  published boolean default false,
  published_at timestamptz,
  updated_at timestamptz default now(),
  author_name text,
  read_minutes int default 1,
  canonical_url text,
  noindex boolean default false,
  facts jsonb default '[]',
  facts_checked boolean default false,
  internal_links jsonb default '[]',
  headings text,
  faqs jsonb default '[]',
  manual_ticks jsonb default '{}',
  seo_score int default 0,
  created_at timestamptz default now()
);

-- Migration for existing projects: add any Blog Agent columns that are missing.
alter table blog_posts add column if not exists cover_alt text;
alter table blog_posts add column if not exists cover_source text default 'upload';
alter table blog_posts add column if not exists language text default 'English';
alter table blog_posts add column if not exists target_reader text;
alter table blog_posts add column if not exists experience_notes text;
alter table blog_posts add column if not exists seo_title text;
alter table blog_posts add column if not exists meta_description text;
alter table blog_posts add column if not exists canonical_url text;
alter table blog_posts add column if not exists focus_keyword text;
alter table blog_posts add column if not exists status text default 'draft';
alter table blog_posts add column if not exists published boolean default false;
alter table blog_posts add column if not exists published_at timestamptz;
alter table blog_posts add column if not exists author_name text;
alter table blog_posts add column if not exists read_minutes int default 1;
alter table blog_posts add column if not exists noindex boolean default false;
alter table blog_posts add column if not exists facts jsonb default '[]';
alter table blog_posts add column if not exists facts_checked boolean default false;
alter table blog_posts add column if not exists internal_links jsonb default '[]';
alter table blog_posts add column if not exists headings text;
alter table blog_posts add column if not exists faqs jsonb default '[]';
alter table blog_posts add column if not exists manual_ticks jsonb default '{}';
alter table blog_posts add column if not exists seo_score int default 0;

-- Auto Blog Agent settings (automation mode, schedule, global switch)
create table if not exists auto_blog_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean default false,
  mode text default 'draft' check (mode in ('draft','auto_publish')),
  posts_per_week int default 2 check (posts_per_week >= 1 and posts_per_week <= 7),
  schedule_days text default 'Mon,Wed,Fri', -- comma separated weekday names
  schedule_time text default '09:00', -- HH:MM in Asia/Kolkata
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

-- Topic queue for the Auto Blog Agent
create table if not exists topic_queue (
  id uuid default gen_random_uuid() primary key,
  topic text not null,
  focus_keyword text not null,
  language text default 'English' check (language in ('English','Hindi','Hinglish')),
  status text default 'queued' check (status in ('queued','used','skipped')),
  source text default 'manual', -- 'manual' or 'ai_suggested'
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

-- Auto Blog run log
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

-- Extend blog_posts with Auto Blog fields
alter table blog_posts add column if not exists sources jsonb default '[]';
alter table blog_posts add column if not exists is_ai_generated boolean default false;
alter table blog_posts add column if not exists sources_verified boolean default false;
alter table blog_posts add column if not exists auto_run_id uuid;

-- Messages (Contact form submissions)
create table if not exists messages (
  id uuid default gen_random_uuid() primary key,
  name text not null,
  email text not null,
  message text not null,
  is_read boolean default false,
  created_at timestamptz default now()
);

-- Row Level Security
alter table profiles enable row level security;
alter table projects enable row level security;
alter table skills enable row level security;
alter table awards enable row level security;
alter table experience enable row level security;
alter table services enable row level security;
alter table testimonials enable row level security;
alter table blog_posts enable row level security;
alter table messages enable row level security;

-- Public read (portfolio frontend)
create policy "Public read profiles" on profiles for select using (true);
create policy "Public read projects" on projects for select using (true);
create policy "Public read skills" on skills for select using (true);
create policy "Public read awards" on awards for select using (true);
create policy "Public read experience" on experience for select using (true);
create policy "Public read services" on services for select using (true);
create policy "Public read testimonials" on testimonials for select using (true);

-- Public insert (contact form submissions)
create policy "Public insert messages" on messages for insert with check (true);

-- Authenticated admin full access
create policy "Admin all profiles" on profiles for all using (auth.uid() is not null);
create policy "Admin all projects" on projects for all using (auth.uid() is not null);
create policy "Admin all skills" on skills for all using (auth.uid() is not null);
create policy "Admin all awards" on awards for all using (auth.uid() is not null);
create policy "Admin all experience" on experience for all using (auth.uid() is not null);
create policy "Admin all services" on services for all using (auth.uid() is not null);
create policy "Admin all testimonials" on testimonials for all using (auth.uid() is not null);

-- Public read only published blog posts whose publish date has passed (frontend blog page)
create policy "Public read published blog posts" on blog_posts for select using (
  published = true AND (published_at IS NULL OR published_at <= now())
);
create policy "Admin all blog_posts" on blog_posts for all using (auth.uid() is not null);

create policy "Admin all messages" on messages for all using (auth.uid() is not null);

-- Auto Blog Agent tables: admin only
alter table auto_blog_settings enable row level security;
alter table topic_queue enable row level security;
alter table auto_blog_run_log enable row level security;

create policy "Admin all auto_blog_settings" on auto_blog_settings for all using (auth.uid() is not null);
create policy "Admin all topic_queue" on topic_queue for all using (auth.uid() is not null);
create policy "Admin all auto_blog_run_log" on auto_blog_run_log for all using (auth.uid() is not null);

-- Seed default auto_blog_settings (OFF by default, Mode A = draft)
insert into auto_blog_settings (enabled, mode, posts_per_week, schedule_days, schedule_time, timezone, max_posts_per_day, ai_daily_cap)
values (false, 'draft', 2, 'Mon,Wed,Fri', '09:00', 'Asia/Kolkata', 1, 10)
on conflict do nothing;

-- Seed default topics
insert into topic_queue (topic, focus_keyword, language, status, source) values
  ('Fast bowling fitness routine for pace bowlers', 'fast bowling fitness', 'English', 'queued', 'manual'),
  ('Injury prevention basics for cricket bowlers', 'bowling injury prevention', 'English', 'queued', 'manual'),
  ('Digital marketing with AI for small businesses', 'AI digital marketing', 'Hinglish', 'queued', 'manual'),
  ('Organic food benefits for athletes', 'organic food athletes', 'Hindi', 'queued', 'manual'),
  ('Best AI tools for video editing in 2026', 'AI video editing tools', 'English', 'queued', 'manual')
on conflict do nothing;

-- ============================================================
-- SCHEDULED AUTO BLOG (run this block in Supabase SQL Editor)
-- Enables pg_cron + pg_net to call the auto-blog-agent Edge Function
-- ============================================================

-- Enable extensions (requires Supabase project with pg_cron available)
-- create extension if not exists pg_cron;
-- create extension if not exists pg_net;

-- Schedule: run every weekday at 09:00 Asia/Kolkata (03:30 UTC)
-- Adjust the cron expression and the secret header value as needed.
-- The AUTO_BLOG_SECRET must be set in Supabase Edge Function env vars.
/*
select cron.schedule(
  'auto-blog-agent-daily',
  '30 3 * * 1-5',  -- 03:30 UTC = 09:00 IST, weekdays only
  $$
  select net.http_post(
    url := 'https://<YOUR_PROJECT_REF>.functions.supabase.co/auto-blog-agent',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-auto-blog-secret', '<YOUR_AUTO_BLOG_SECRET>'
    ),
    body := jsonb_build_object('force_run', true)
  ) as request_id;
  $$
);
*/

-- ============================================================
-- Seed a default profile row
insert into profiles (name, role, from_location, company, program, institution, interests, email)
values (
  'Punit Kundu',
  'Fast bowler',
  'Kaithal, Haryana',
  'Founder, Kundu Naturals',
  'Digital Marketing with AI',
  'Zed-King Group of Institutions',
  'Video editing, AI coding',
  'kundupunit927@gmail.com'
) on conflict do nothing;
