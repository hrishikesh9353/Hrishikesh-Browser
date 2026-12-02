create table if not exists public.browser_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.hrx_ai_messages (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) <= 5000),
  model text,
  created_at timestamptz not null default now()
);

create index if not exists hrx_ai_messages_user_created_idx
  on public.hrx_ai_messages (user_id, created_at desc);

create table if not exists public.support_tickets (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  email text,
  title text not null check (char_length(title) <= 120),
  message text not null check (char_length(message) <= 5000),
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved')),
  created_at timestamptz not null default now()
);

create index if not exists support_tickets_created_idx
  on public.support_tickets (created_at desc);

alter table public.browser_profiles enable row level security;
alter table public.hrx_ai_messages enable row level security;
alter table public.support_tickets enable row level security;

revoke all on public.browser_profiles from anon, authenticated;
revoke all on public.hrx_ai_messages from anon, authenticated;
revoke all on public.support_tickets from anon, authenticated;

create table if not exists public.hrx_user_plans (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'go', 'pro')),
  updated_at timestamptz not null default now()
);
create table if not exists public.hrx_ai_usage_daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null default (now() at time zone 'utc')::date,
  request_count integer not null default 0,
  primary key(user_id, usage_date)
);
create table if not exists public.hrx_ai_conversations (
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id text not null,
  conversation jsonb not null,
  updated_at timestamptz not null default now(),
  primary key(user_id, conversation_id)
);
alter table public.hrx_user_plans enable row level security;
alter table public.hrx_ai_usage_daily enable row level security;
alter table public.hrx_ai_conversations enable row level security;
revoke all on public.hrx_user_plans, public.hrx_ai_usage_daily, public.hrx_ai_conversations from anon, authenticated;

create or replace function public.consume_hrx_ai_usage(p_user_id uuid, p_daily_limit integer, p_feature text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare updated_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || (now() at time zone 'utc')::date::text, 0));
  insert into public.hrx_ai_usage_daily(user_id, usage_date, request_count)
  values (p_user_id, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, usage_date) do update
    set request_count = public.hrx_ai_usage_daily.request_count + 1
    where public.hrx_ai_usage_daily.request_count < greatest(p_daily_limit, 1)
  returning request_count into updated_count;
  return updated_count is not null;
end;
$$;
revoke all on function public.consume_hrx_ai_usage(uuid, integer, text) from public, anon, authenticated;
grant all on public.hrx_user_plans, public.hrx_ai_usage_daily, public.hrx_ai_conversations to service_role;
grant execute on function public.consume_hrx_ai_usage(uuid, integer, text) to service_role;

create or replace function public.replace_hrx_ai_conversations(p_user_id uuid, p_conversations jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare saved_count integer;
begin
  delete from public.hrx_ai_conversations where user_id = p_user_id;
  insert into public.hrx_ai_conversations(user_id, conversation_id, conversation, updated_at)
  select p_user_id, item->>'id', item, now()
  from jsonb_array_elements(coalesce(p_conversations, '[]'::jsonb)) as items(item)
  where jsonb_typeof(item) = 'object' and length(item->>'id') between 1 and 80;
  get diagnostics saved_count = row_count;
  return saved_count;
end;
$$;
revoke all on function public.replace_hrx_ai_conversations(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_hrx_ai_conversations(uuid, jsonb) to service_role;
