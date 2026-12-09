-- healthy-elf-wealthy-elf (Telegram habit + expense logger on Cloudflare Workers): users with XP totals, health logs,
-- expense logs and per-habit streaks. Same tables as the SQLite version. Health and spending are personal data:
-- only the app role can read them, and the schema is not exposed over the Data API.
-- App role: healthy_elf_wealthy_elf_app (password via scripts/provision.mjs healthy_elf_wealthy_elf).
-- The Worker repo keeps an identical copy as schema.sql for its tests: change both together.

create schema if not exists healthy_elf_wealthy_elf;

create table if not exists healthy_elf_wealthy_elf.users (
  telegram_id bigint primary key,
  username    text,
  health_xp   integer not null default 0,
  wealth_xp   integer not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists healthy_elf_wealthy_elf.health_logs (
  id         bigint generated always as identity primary key,
  user_id    bigint not null references healthy_elf_wealthy_elf.users (telegram_id) on delete cascade,
  habit_type text not null check (habit_type in ('sleep', 'water', 'workout', 'mood')),
  value      text not null,              -- raw value, e.g. "7.5 hours", "1.5L", "yes", "good"
  logged_at  timestamptz not null default now(),
  log_date   date not null               -- UTC day, used for streaks
);
create index if not exists idx_hewe_health_user on healthy_elf_wealthy_elf.health_logs (user_id, log_date);

create table if not exists healthy_elf_wealthy_elf.finance_logs (
  id        bigint generated always as identity primary key,
  user_id   bigint not null references healthy_elf_wealthy_elf.users (telegram_id) on delete cascade,
  amount    numeric(12, 2) not null,
  category  text not null,
  note      text,
  logged_at timestamptz not null default now(),
  log_date  date not null
);
create index if not exists idx_hewe_finance_user on healthy_elf_wealthy_elf.finance_logs (user_id, log_date);

create table if not exists healthy_elf_wealthy_elf.streaks (
  user_id          bigint not null references healthy_elf_wealthy_elf.users (telegram_id) on delete cascade,
  habit_type       text not null,
  current_streak   integer not null default 0,
  longest_streak   integer not null default 0,
  last_logged_date date,
  primary key (user_id, habit_type)
);

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'healthy_elf_wealthy_elf_app') then
    create role healthy_elf_wealthy_elf_app nologin;
  end if;
end $$;

revoke all on schema healthy_elf_wealthy_elf from public;
grant usage on schema healthy_elf_wealthy_elf to healthy_elf_wealthy_elf_app;
grant select, insert, update, delete on all tables in schema healthy_elf_wealthy_elf to healthy_elf_wealthy_elf_app;
alter default privileges in schema healthy_elf_wealthy_elf grant select, insert, update, delete on tables to healthy_elf_wealthy_elf_app;
