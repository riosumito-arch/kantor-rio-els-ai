create table if not exists public.social_oauth_states (
  state_hash text primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('instagram', 'tiktok')),
  redirect_uri text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists social_oauth_states_expiry_idx
  on public.social_oauth_states (expires_at);

create table if not exists public.social_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  provider text not null check (provider in ('instagram', 'tiktok')),
  external_account_id text not null,
  display_name text not null,
  encrypted_access_token text not null,
  encrypted_refresh_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  granted_scopes text[] not null default '{}',
  connected_by uuid not null references auth.users(id),
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, provider)
);

alter table public.social_oauth_states enable row level security;
alter table public.social_accounts enable row level security;
revoke all on public.social_oauth_states from anon, authenticated;
revoke all on public.social_accounts from anon, authenticated;
grant all on public.social_oauth_states to service_role;
grant all on public.social_accounts to service_role;
