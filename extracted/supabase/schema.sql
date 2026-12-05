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
