-- DELIBERATELY VULNERABLE. Do not deploy.
-- The same tables as the real migration, written the way AI builders and quick tutorials often write them.
-- Used by tests/vulnerable.test.ts and docs/sample-security-report.md to show each mistake and its fix.


create table public.orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null
);

create table public.memberships (
  org_id uuid not null references public.orgs (id),
  user_id uuid not null references auth.users (id),
  role text not null default 'member',
  primary key (org_id, user_id)
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id),
  name text not null,
  created_by uuid not null default auth.uid()
);

create table public.subscriptions (
  org_id uuid primary key references public.orgs (id),
  status text not null default 'none'
);

alter table public.orgs enable row level security;
alter table public.memberships enable row level security;
alter table public.projects enable row level security;
-- FINDING V1: RLS never enabled on subscriptions.

-- FINDING V2: "enable RLS" plus a policy that allows everything.
create policy "Enable read access for all users" on public.projects for select using (true);
create policy "Users can insert projects" on public.projects for insert to authenticated with check (true);

-- FINDING V3: update policy checks the OLD row (USING) but the NEW row is allowed anywhere (WITH CHECK true).
-- Note: leaving WITH CHECK out is safe in Postgres (USING is reused); an explicit permissive check is the bug.
create policy "Members can update projects" on public.projects for update to authenticated
  using (exists (select 1 from public.memberships m where m.org_id = projects.org_id and m.user_id = auth.uid()))
  with check (true);

-- FINDING V4: users can add themselves to any org.
create policy "Users can join" on public.memberships for insert to authenticated
  with check (user_id = auth.uid());
create policy "Users see own memberships" on public.memberships for select to authenticated
  using (user_id = auth.uid());
create policy "Members see org" on public.orgs for select to authenticated
  using (exists (select 1 from public.memberships m where m.org_id = orgs.id and m.user_id = auth.uid()));

-- FINDING V5: a view runs with its owner's rights and skips RLS on the table underneath.
create view public.project_list as select p.id, p.name, p.org_id, o.name as org_name
  from public.projects p join public.orgs o on o.id = p.org_id;

-- FINDING V6: SECURITY DEFINER function exposed through the API with no membership check.
create function public.get_org_projects(target_org uuid) returns setof public.projects
language sql security definer
as $$ select * from public.projects where org_id = target_org $$;
