# Next.js + Supabase + Stripe subscriptions (sample project)

A multi-tenant team SaaS: organisations, members, projects, and a Pro plan billed with Stripe subscriptions.
It shows how to keep each organisation's data separate with Supabase row level security, and how to keep plan
status correct with Stripe webhooks.

> Sample project. Stripe test mode only (live keys are refused), no real users or data.

**Stack:** Next.js 16 (App Router, server actions, proxy), TypeScript, Supabase (Postgres, RLS, magic-link auth,
`@supabase/ssr`), Stripe Node SDK v23 (Checkout subscriptions, customer portal, webhooks), Vitest, PGlite.

## The two things this project is about

### 1. Tenant isolation that is tested, not assumed

`supabase/migrations/20261202000000_init.sql` enables RLS on every table and routes all tenant checks through
`private.is_member()` / `private.is_owner()` (security definer, pinned `search_path`, not exposed through the API).

`tests/rls.test.ts` runs the real migration on Postgres (PGlite, in-process) and logs in as users from two
organisations, exactly like the Supabase API does. It checks that a user cannot:

- read, insert into, or edit another organisation's projects
- move a project into another organisation
- add themselves to another organisation, or promote themselves to owner
- change their own plan status, or read the webhook event log
- call internal helper functions anonymously

### 2. Billing that stays correct when Stripe retries or reorders events

`src/lib/billing.ts` is pure logic with a repository interface, tested in `tests/billing.test.ts`:

- signature checked on the raw body, duplicates ignored by event id
- a subscription event that arrives before `checkout.session.completed` returns 500, so Stripe retries it
- an older event can never overwrite a newer one (for example, a late `updated: active` after a cancellation)
- the period end is read from subscription items, where current Stripe API versions put it
- only the org owner can open Checkout or the customer portal; plan status is written only by the webhook

## Sample security report

[`docs/sample-security-report.md`](docs/sample-security-report.md) is a review of a deliberately vulnerable version
of the same schema ([`examples/vulnerable/schema.sql`](examples/vulnerable/schema.sql)): six findings ranked by
severity, each with a plain-English explanation, proof and fix. `tests/vulnerable.test.ts` proves each leak is real.

## Run it

```bash
npm install
npm test             # 26 tests: RLS (secure + vulnerable schema) and billing webhooks
npm run typecheck
npm run build
```

With a Supabase project (local `supabase start` or hosted):

1. Run `supabase/migrations/20261202000000_init.sql`.
2. `cp .env.example .env.local` and fill in the Supabase and Stripe **test** keys plus a recurring `STRIPE_PRICE_ID`.
3. `stripe listen --forward-to localhost:3000/api/webhooks/stripe` and put the `whsec_` secret in `.env.local`.
4. `npm run dev`, sign in with a magic link, create an organisation, upgrade with test card `4242 4242 4242 4242`.

## Production notes

- Add invitations by email (owners currently add members by user id only through SQL).
- Keep `stripe_events` small with a scheduled cleanup.
- Add a reconciliation job that compares Stripe subscriptions with the `subscriptions` table each night.
