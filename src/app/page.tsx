import { revalidatePath } from "next/cache";
import { userClient } from "@/lib/supabase";
import { hasPaidAccess } from "@/lib/billing";
import { BillingButton, SignIn } from "@/components/client";

export const instant = false; // per-user dashboard, always rendered on request

const FREE_PROJECT_LIMIT = 3;

async function createOrg(formData: FormData) {
  "use server";
  const supabase = await userClient();
  await supabase.rpc("create_org", { org_name: String(formData.get("name") ?? "").slice(0, 80) });
  revalidatePath("/");
}

async function addProject(formData: FormData) {
  "use server";
  const supabase = await userClient();
  const orgId = String(formData.get("orgId"));
  // The plan limit is checked on the server; RLS still decides which org the user may write to.
  const [{ count }, { data: sub }] = await Promise.all([
    supabase.from("projects").select("id", { count: "exact", head: true }).eq("org_id", orgId),
    supabase.from("subscriptions").select("status").eq("org_id", orgId).maybeSingle(),
  ]);
  if (!hasPaidAccess(sub?.status) && (count ?? 0) >= FREE_PROJECT_LIMIT) return;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  await supabase.from("projects").insert({ org_id: orgId, name: String(formData.get("name") ?? "").slice(0, 120), created_by: user?.id });
  revalidatePath("/");
}

export default async function Home() {
  const supabase = await userClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return (
      <main className="max-w-xl mx-auto p-8 space-y-4">
        <h1 className="text-3xl font-bold">Team projects (sample SaaS)</h1>
        <p className="text-gray-600">Next.js + Supabase + Stripe subscriptions. Every query runs as the signed-in user through row level security.</p>
        <SignIn />
      </main>
    );
  }

  const { data: orgs } = await supabase
    .from("memberships")
    .select("role, orgs(id, name, subscriptions(status, current_period_end, cancel_at_period_end), projects(id, name))")
    .eq("user_id", user.id);

  return (
    <main className="max-w-3xl mx-auto p-8 space-y-6">
      <h1 className="text-2xl font-bold">Your organisations</h1>
      <form action={createOrg} className="flex gap-2">
        <input name="name" required className="border rounded px-3 py-2 flex-1" placeholder="New organisation name" />
        <button className="bg-black text-white rounded px-4 py-2">Create</button>
      </form>

      {(orgs ?? []).map((m) => {
        const org = m.orgs as unknown as {
          id: string;
          name: string;
          subscriptions: { status: string; current_period_end: string | null; cancel_at_period_end: boolean } | null;
          projects: { id: string; name: string }[];
        };
        const status = org.subscriptions?.status ?? "none";
        const paid = hasPaidAccess(status);
        return (
          <section key={org.id} className="border rounded p-4 space-y-3">
            <div className="flex justify-between items-center gap-4">
              <h2 className="text-lg font-semibold">
                {org.name} <span className="text-sm text-gray-500">({m.role})</span>
              </h2>
              <span className="text-sm">
                Plan: {paid ? "Pro" : "Free"} · {status}
                {org.subscriptions?.cancel_at_period_end && " · cancels at period end"}
              </span>
            </div>
            {m.role === "owner" && (
              <div className="flex gap-2">
                {!paid && <BillingButton orgId={org.id} action="checkout" label="Upgrade to Pro" />}
                {org.subscriptions && status !== "none" && <BillingButton orgId={org.id} action="portal" label="Manage billing" />}
              </div>
            )}
            <ul className="list-disc ml-6">
              {org.projects.map((p) => (
                <li key={p.id}>{p.name}</li>
              ))}
            </ul>
            <form action={addProject} className="flex gap-2">
              <input type="hidden" name="orgId" value={org.id} />
              <input name="name" required className="border rounded px-3 py-1 flex-1" placeholder="Project name" />
              <button className="border rounded px-3 py-1">Add</button>
            </form>
            {!paid && <p className="text-xs text-gray-500">Free plan: up to {FREE_PROJECT_LIMIT} projects.</p>}
          </section>
        );
      })}
    </main>
  );
}
