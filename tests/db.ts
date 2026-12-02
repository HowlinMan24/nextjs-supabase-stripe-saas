import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

export const ALICE = "11111111-1111-1111-1111-111111111111"; // owner of Acme
export const BOB = "22222222-2222-2222-2222-222222222222"; // owner of Globex
export const CAROL = "33333333-3333-3333-3333-333333333333"; // member of Acme
export const ACME = "aaaaaaaa-0000-0000-0000-000000000001";
export const GLOBEX = "bbbbbbbb-0000-0000-0000-000000000002";

/** Fresh Postgres with the Supabase shim, the given schema, and two tenants of seed data. */
export async function setup(schemaFile: string) {
  const db = new PGlite();
  await db.exec(read("supabase/tests/supabase-shim.sql"));
  await db.exec(read(schemaFile));
  await db.exec(`
    insert into auth.users (id, email) values
      ('${ALICE}', 'alice@acme.test'), ('${BOB}', 'bob@globex.test'), ('${CAROL}', 'carol@acme.test');
    insert into public.orgs (id, name) values ('${ACME}', 'Acme'), ('${GLOBEX}', 'Globex');
    insert into public.memberships (org_id, user_id, role) values
      ('${ACME}', '${ALICE}', 'owner'), ('${GLOBEX}', '${BOB}', 'owner'), ('${ACME}', '${CAROL}', 'member');
    insert into public.projects (org_id, name, created_by) values
      ('${ACME}', 'Acme launch plan', '${ALICE}'), ('${GLOBEX}', 'Globex secret roadmap', '${BOB}');
    insert into public.subscriptions (org_id, status) values ('${ACME}', 'none'), ('${GLOBEX}', 'active');
  `);
  return db;
}

/**
 * Runs SQL as a signed-in Supabase user (role authenticated, JWT sub = userId), the same way PostgREST does.
 * Pass userId = null to run as the anon role.
 */
export async function as<T = Record<string, unknown>>(db: PGlite, userId: string | null, sql: string, params: unknown[] = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${userId ? "authenticated" : "anon"}`);
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify(userId ? { sub: userId, role: "authenticated" } : { role: "anon" }),
    ]);
    return (await tx.query<T>(sql, params)).rows;
  });
}

/** Same as `as`, but returns the error message instead of throwing (for "this must be blocked" checks). */
export async function tryAs(db: PGlite, userId: string | null, sql: string, params: unknown[] = []) {
  try {
    return { rows: await as(db, userId, sql, params), error: null as string | null };
  } catch (e) {
    return { rows: [], error: (e as Error).message };
  }
}
