import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { ACME, ALICE, BOB, CAROL, GLOBEX, as, setup, tryAs } from "./db";

// The real migration: every test logs in as one tenant and tries to reach the other.
let db: PGlite;
beforeEach(async () => {
  db = await setup("supabase/migrations/20261202000000_init.sql");
});

describe("tenant isolation (secure schema)", () => {
  it("a user only sees their own org's projects", async () => {
    const rows = await as<{ name: string }>(db, ALICE, "select name from public.projects order by name");
    expect(rows.map((r) => r.name)).toEqual(["Acme launch plan"]);
  });

  it("anonymous visitors see nothing", async () => {
    expect(await as(db, null, "select * from public.projects")).toEqual([]);
    expect(await as(db, null, "select * from public.subscriptions")).toEqual([]);
  });

  it("a user cannot insert a project into another org", async () => {
    const r = await tryAs(db, ALICE, `insert into public.projects (org_id, name) values ('${GLOBEX}', 'planted')`);
    expect(r.error).toMatch(/row-level security/);
  });

  it("a member cannot move a project into another org (WITH CHECK on update)", async () => {
    await tryAs(db, CAROL, `update public.projects set org_id = '${GLOBEX}' where name = 'Acme launch plan'`);
    const rows = await as<{ org_id: string }>(db, ALICE, "select org_id from public.projects");
    expect(rows).toEqual([{ org_id: ACME }]);
  });

  it("a user cannot edit another org's rows (update silently matches nothing)", async () => {
    await as(db, ALICE, "update public.projects set name = 'hacked'");
    const rows = await as<{ name: string }>(db, BOB, "select name from public.projects");
    expect(rows).toEqual([{ name: "Globex secret roadmap" }]);
  });

  it("a user cannot add themselves to another org", async () => {
    const r = await tryAs(db, ALICE, `insert into public.memberships (org_id, user_id, role) values ('${GLOBEX}', '${ALICE}', 'owner')`);
    expect(r.error).toMatch(/row-level security/);
  });

  it("a plain member cannot invite people or promote themselves", async () => {
    const invite = await tryAs(db, CAROL, `insert into public.memberships (org_id, user_id, role) values ('${ACME}', '${BOB}', 'member')`);
    expect(invite.error).toMatch(/row-level security/);
    await tryAs(db, CAROL, `update public.memberships set role = 'owner' where user_id = '${CAROL}'`);
    const rows = await as<{ role: string }>(db, ALICE, `select role from public.memberships where user_id = '${CAROL}'`);
    expect(rows).toEqual([{ role: "member" }]);
  });

  it("members can read but never write their subscription status", async () => {
    expect(await as(db, ALICE, "select status from public.subscriptions")).toEqual([{ status: "none" }]);
    const r = await tryAs(db, ALICE, "update public.subscriptions set status = 'active'");
    expect(r.error).toMatch(/permission denied/);
  });

  it("webhook idempotency table is invisible to API users", async () => {
    const r = await tryAs(db, ALICE, "select * from public.stripe_events");
    expect(r.error).toMatch(/permission denied/);
  });

  it("helper functions are not callable by anonymous users", async () => {
    const r = await tryAs(db, null, `select private.is_member('${ACME}')`);
    expect(r.error).toMatch(/permission denied/);
  });

  it("create_org makes the caller owner and only works when signed in", async () => {
    const [{ create_org }] = await as<{ create_org: string }>(db, BOB, "select public.create_org('Bob side project')");
    const mine = await as(db, BOB, `select role from public.memberships where org_id = '${create_org}'`);
    expect(mine).toEqual([{ role: "owner" }]);
    const anon = await tryAs(db, null, "select public.create_org('x')");
    expect(anon.error).toMatch(/permission denied/);
  });

  it("the service role (webhook) can update subscriptions", async () => {
    await db.exec(`set role service_role; update public.subscriptions set status = 'active' where org_id = '${ACME}'; reset role;`);
    expect(await as(db, CAROL, "select status from public.subscriptions")).toEqual([{ status: "active" }]);
  });
});
