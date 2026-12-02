import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { BillingRepo, SubscriptionRow } from "./billing";

const url = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;

/** Per-request client acting as the signed-in user. Every query goes through RLS. */
export async function userClient() {
  const store = await cookies();
  return createServerClient(url(), process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          list.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          /* called from a Server Component: the proxy refreshes the session instead */
        }
      },
    },
  });
}

/**
 * Service-role client. Bypasses RLS, so it is used ONLY in the Stripe webhook,
 * never imported into client components, and the key never has a NEXT_PUBLIC_ prefix.
 */
export function serviceClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createClient(url(), key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function supabaseBillingRepo(): BillingRepo {
  const db = serviceClient();
  return {
    async seen(id) {
      const { data, error } = await db.from("stripe_events").select("id").eq("id", id).maybeSingle();
      if (error) throw error;
      return !!data;
    },
    async markSeen(id, type) {
      const { error } = await db.from("stripe_events").insert({ id, type });
      if (error && error.code !== "23505") throw error; // unique violation = already recorded
    },
    async linkCustomer(orgId, customerId) {
      const { error } = await db
        .from("subscriptions")
        .upsert({ org_id: orgId, stripe_customer_id: customerId }, { onConflict: "org_id" });
      if (error) throw error;
    },
    async getByCustomer(customerId) {
      const { data, error } = await db
        .from("subscriptions")
        .select("org_id, updated_at, stripe_subscription_id")
        .eq("stripe_customer_id", customerId)
        .maybeSingle();
      if (error) throw error;
      // A row only created by linkCustomer has no subscription yet; treat its timestamp as unset.
      return data ? { org_id: data.org_id, updated_at: data.stripe_subscription_id ? data.updated_at : null } : null;
    },
    async updateByCustomer(row: SubscriptionRow) {
      const { error } = await db.from("subscriptions").update(row).eq("stripe_customer_id", row.stripe_customer_id);
      if (error) throw error;
    },
  };
}
