import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { ALICE, GLOBEX, as, setup, tryAs } from "./db";

// Evidence for docs/sample-security-report.md: each test PROVES a leak in the deliberately vulnerable schema.
// If one of these starts failing, the vulnerable example no longer demonstrates its finding.
let db: PGlite;
beforeEach(async () => {
  db = await setup("examples/vulnerable/schema.sql");
});

describe("vulnerable schema: each finding is exploitable", () => {
  it("V1: RLS off on subscriptions, so any user can make their plan active for free", async () => {
    await as(db, ALICE, "update public.subscriptions set status = 'active'");
    const rows = await db.query("select status from public.subscriptions");
    expect(rows.rows.every((r) => (r as { status: string }).status === "active")).toBe(true);
  });

  it("V2: using (true) lets anonymous visitors read every tenant's projects", async () => {
    const rows = await as<{ name: string }>(db, null, "select name from public.projects order by name");
    expect(rows.map((r) => r.name)).toContain("Globex secret roadmap");
  });

  it("V2: with check (true) lets a user plant rows in another org", async () => {
    const r = await tryAs(db, ALICE, `insert into public.projects (org_id, name) values ('${GLOBEX}', 'planted')`);
    expect(r.error).toBeNull();
  });

  it("V3: with check (true) on update lets a member move a project into another org", async () => {
    await as(db, ALICE, `update public.projects set org_id = '${GLOBEX}' where name = 'Acme launch plan'`);
    const rows = await db.query("select org_id from public.projects where name = 'Acme launch plan'");
    expect((rows.rows[0] as { org_id: string }).org_id).toBe(GLOBEX);
  });

  it("V4: a user can add themselves to another org as owner", async () => {
    const r = await tryAs(db, ALICE, `insert into public.memberships (org_id, user_id, role) values ('${GLOBEX}', '${ALICE}', 'owner')`);
    expect(r.error).toBeNull();
  });

  it("V5: a view bypasses RLS and shows other tenants' data", async () => {
    await db.exec("drop policy \"Enable read access for all users\" on public.projects"); // even with the bad policy gone...
    const rows = await as<{ org_name: string }>(db, ALICE, "select org_name from public.project_list");
    expect(rows.map((r) => r.org_name)).toContain("Globex");
  });

  it("V6: a SECURITY DEFINER function returns another org's projects", async () => {
    await db.exec("drop policy \"Enable read access for all users\" on public.projects");
    const rows = await as<{ name: string }>(db, ALICE, `select name from public.get_org_projects('${GLOBEX}')`);
    expect(rows.map((r) => r.name)).toEqual(["Globex secret roadmap"]);
  });
});
