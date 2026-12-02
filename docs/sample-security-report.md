# Sample security report: multi-tenant Supabase app

> **Sample report on a deliberately vulnerable demo schema** (`examples/vulnerable/schema.sql`), written to show the
> format and depth of a Supabase security review. Not client work and no real data. Every finding below is proven
> by an automated test in `tests/vulnerable.test.ts`, and the fix is proven by `tests/rls.test.ts`.

**App:** team projects SaaS with organisations, members, projects and Stripe subscriptions.
**Method:** read the schema and policies, then log in as users from two different organisations (Acme and Globex)
and try to read and change the other organisation's data, the same way the Supabase API does (role `authenticated`
with a JWT `sub`), plus anonymous access.

## Summary

| # | Finding | Severity | Who can exploit it |
| --- | --- | --- | --- |
| V1 | RLS not enabled on `subscriptions` | Critical | Any signed-in user |
| V2 | `using (true)` / `with check (true)` policies on `projects` | Critical | Anyone with the public anon key |
| V4 | Users can add themselves to any organisation | Critical | Any signed-in user |
| V5 | View `project_list` bypasses RLS | High | Any signed-in user |
| V6 | `SECURITY DEFINER` function with no membership check | High | Any signed-in user |
| V3 | Update policy lets a row move to another organisation | Medium | Members of any organisation |

Top fixes before launch: V1, V2 and V4. Each is a one-line change in a policy, and each currently leaks every
customer's data or lets anyone use the paid plan for free.

## Findings

### V1. RLS not enabled on `subscriptions` (Critical)

**What is wrong.** The table has no row level security, and Supabase grants table access to signed-in users by default.

**Why it matters.** Any user can run `update subscriptions set status = 'active'` from the browser console and get the
paid plan for free, for every organisation.

**Evidence.** `V1: RLS off on subscriptions, so any user can make their plan active for free`.

**Fix.** Enable RLS, allow members to read only their own row, and give users no write access. Only the Stripe
webhook (service role) changes plan status:

```sql
alter table public.subscriptions enable row level security;
create policy subscriptions_select on public.subscriptions for select to authenticated
  using (private.is_member(org_id));
revoke insert, update, delete on public.subscriptions from anon, authenticated;
```

### V2. Policies that allow everything (Critical)

**What is wrong.** `projects` has RLS enabled, but the select policy is `using (true)` (the default template name
"Enable read access for all users") and the insert policy is `with check (true)`.

**Why it matters.** RLS looks enabled in the dashboard, but every project of every organisation is readable with only
the public anon key, without signing in. Users can also create rows inside other organisations.

**Evidence.** `V2: using (true) lets anonymous visitors read every tenant's projects` and
`V2: with check (true) lets a user plant rows in another org`.

**Fix.** Scope every policy to the caller's organisations:

```sql
create policy projects_select on public.projects for select to authenticated
  using (private.is_member(org_id));
create policy projects_insert on public.projects for insert to authenticated
  with check (private.is_member(org_id) and created_by = (select auth.uid()));
```

### V3. Update policy lets a row move to another organisation (Medium)

**What is wrong.** The update policy checks the old row (`using`) but allows any new row (`with check (true)`).

**Why it matters.** A member can change `org_id` and push their project into another organisation's workspace.

**Evidence.** `V3: with check (true) on update lets a member move a project into another org`.

**Fix.** Use the same membership check for the new row. (Leaving `with check` out entirely is also safe in Postgres,
because the `using` expression is reused, but writing it explicitly makes the intent clear.)

```sql
create policy projects_update on public.projects for update to authenticated
  using (private.is_member(org_id)) with check (private.is_member(org_id));
```

### V4. Users can add themselves to any organisation (Critical)

**What is wrong.** The membership insert policy only checks `user_id = auth.uid()`, so users can insert themselves
into any organisation, with any role.

**Why it matters.** A user joins a competitor's organisation as `owner` and then sees and controls everything in it.

**Evidence.** `V4: a user can add themselves to another org as owner`.

**Fix.** Only owners add members, and creating an organisation (plus its first owner) happens in one function:

```sql
create policy memberships_insert on public.memberships for insert to authenticated
  with check (private.is_owner(org_id));
-- public.create_org(name): SECURITY DEFINER, search_path = '', inserts org + owner for auth.uid()
```

### V5. View bypasses RLS (High)

**What is wrong.** `project_list` is a normal view. Views run with the rights of their owner, so RLS on `projects` is
skipped.

**Why it matters.** Even after V2 is fixed, the view still shows every organisation's projects.

**Evidence.** `V5: a view bypasses RLS and shows other tenants' data`.

**Fix.** Create views with `security_invoker = true` (Postgres 15+), or drop the view and query the table:

```sql
create view public.project_list with (security_invoker = true) as ...;
```

### V6. SECURITY DEFINER function without a membership check (High)

**What is wrong.** `get_org_projects(org)` runs as its owner (bypassing RLS), sits in the exposed `public` schema, and
returns any organisation's projects for any id passed in.

**Why it matters.** Anyone can call it through the API with another organisation's id.

**Evidence.** `V6: a SECURITY DEFINER function returns another org's projects`.

**Fix.** Prefer `security invoker`. If definer rights are needed, check membership inside the function, pin
`search_path = ''`, keep it out of `public`, and revoke `execute` from `anon`.

## Also checked in the app code (no findings in the fixed version)

- **Service role key** is used only in the Stripe webhook route and never has a `NEXT_PUBLIC_` prefix.
- **Auth on the server** uses `supabase.auth.getUser()`, which validates the token, not only `getSession()`.
- **Billing actions** (Checkout, customer portal) are limited to the organisation owner on the server.
- **Plan status** is written only from verified Stripe webhooks, never from the browser.
- **Webhooks** verify the signature on the raw body, ignore duplicates, retry events that arrive early, and never
  let an older event overwrite a newer cancellation.
- **Plan limits** (free plan: 3 projects) are enforced on the server, not only hidden in the UI.

## What was done well

- Every table in the fixed schema has RLS enabled, including the internal `stripe_events` table.
- Helper functions are in a private schema with a pinned `search_path`.
- Tenant checks are in one place (`private.is_member`, `private.is_owner`), so policies stay short and consistent.
