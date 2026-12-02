-- Multi-tenant SaaS schema: organisations, members, projects, Stripe subscriptions.
-- Every table has RLS on. Tenant checks go through private.is_member / private.is_owner.
-- Supabase grants table privileges to anon and authenticated by default, so RLS is what protects the data.


create table public.orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  created_at timestamptz not null default now()
);

create table public.memberships (
  org_id uuid not null references public.orgs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  primary key (org_id, user_id)
);
create index memberships_user_idx on public.memberships (user_id);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  created_by uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now()
);
create index projects_org_idx on public.projects (org_id);

-- Written only by the Stripe webhook (service role). Members can read their own org's row.
create table public.subscriptions (
  org_id uuid primary key references public.orgs (id) on delete cascade,
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  status text not null default 'none',
  price_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Webhook idempotency: each Stripe event id is applied once.
create table public.stripe_events (
  id text primary key,
  type text not null,
  received_at timestamptz not null default now()
);

-- Helpers live outside the exposed "public" schema so they can't be called through the API directly.
-- SECURITY DEFINER avoids RLS recursion on memberships; search_path is pinned so it can't be hijacked.
create schema if not exists private;

create function private.is_member(target_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = target_org and m.user_id = (select auth.uid())
  );
$$;

create function private.is_owner(target_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = target_org and m.user_id = (select auth.uid()) and m.role = 'owner'
  );
$$;

revoke all on schema private from public;
grant usage on schema private to authenticated;
revoke all on all functions in schema private from public;
grant execute on function private.is_member(uuid), private.is_owner(uuid) to authenticated;

-- Creating an org and its first owner must happen together, so it is a function, not two inserts.
create function public.create_org(org_name text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  new_id uuid;
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'not signed in';
  end if;
  insert into public.orgs (name) values (org_name) returning id into new_id;
  insert into public.memberships (org_id, user_id, role) values (new_id, uid, 'owner');
  return new_id;
end;
$$;
revoke execute on function public.create_org(text) from public, anon;
grant execute on function public.create_org(text) to authenticated;

alter table public.orgs enable row level security;
alter table public.memberships enable row level security;
alter table public.projects enable row level security;
alter table public.subscriptions enable row level security;
alter table public.stripe_events enable row level security;

-- orgs
create policy orgs_select on public.orgs for select to authenticated
  using (private.is_member(id));
create policy orgs_update on public.orgs for update to authenticated
  using (private.is_owner(id)) with check (private.is_owner(id));

-- memberships: members see their org's members; only owners add or remove people; nobody edits roles via the API.
create policy memberships_select on public.memberships for select to authenticated
  using (private.is_member(org_id));
create policy memberships_insert on public.memberships for insert to authenticated
  with check (private.is_owner(org_id));
create policy memberships_delete on public.memberships for delete to authenticated
  using (private.is_owner(org_id) and user_id <> (select auth.uid()));

-- projects: WITH CHECK on update stops a member moving a row into another org.
create policy projects_select on public.projects for select to authenticated
  using (private.is_member(org_id));
create policy projects_insert on public.projects for insert to authenticated
  with check (private.is_member(org_id) and created_by = (select auth.uid()));
create policy projects_update on public.projects for update to authenticated
  using (private.is_member(org_id)) with check (private.is_member(org_id));
create policy projects_delete on public.projects for delete to authenticated
  using (private.is_owner(org_id));

-- subscriptions: read-only for members. No write policy, so only the service role can change plan status.
create policy subscriptions_select on public.subscriptions for select to authenticated
  using (private.is_member(org_id));
revoke insert, update, delete on public.subscriptions from anon, authenticated;

-- stripe_events: no policies at all, service role only.
revoke all on public.stripe_events from anon, authenticated;
