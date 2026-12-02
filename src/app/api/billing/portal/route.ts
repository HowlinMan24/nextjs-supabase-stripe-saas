import { stripe, appUrl } from "@/lib/stripe";
import { userClient } from "@/lib/supabase";

/** Opens Stripe's customer portal (change card, cancel, invoices) for an org the caller owns. */
export async function POST(request: Request) {
  const supabase = await userClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "sign in first" }, { status: 401 });

  const { orgId } = await request.json().catch(() => ({}));
  const { data: membership } = await supabase
    .from("memberships")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (membership?.role !== "owner") return Response.json({ error: "only the org owner can manage billing" }, { status: 403 });

  const { data: sub } = await supabase.from("subscriptions").select("stripe_customer_id").eq("org_id", orgId).maybeSingle();
  if (!sub?.stripe_customer_id) return Response.json({ error: "no billing account yet" }, { status: 400 });

  const portal = await stripe().billingPortal.sessions.create({ customer: sub.stripe_customer_id, return_url: appUrl() });
  return Response.json({ url: portal.url });
}
