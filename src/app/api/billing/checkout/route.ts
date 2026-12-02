import { stripe, appUrl } from "@/lib/stripe";
import { serviceClient, userClient } from "@/lib/supabase";

/** Starts a subscription Checkout for an org. Only the org's owner may do this; RLS enforces what they can read. */
export async function POST(request: Request) {
  const supabase = await userClient();
  const {
    data: { user },
  } = await supabase.auth.getUser(); // getUser() validates the JWT with Supabase; getSession() alone does not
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
  let customerId = sub?.stripe_customer_id ?? null;
  if (!customerId) {
    const customer = await stripe().customers.create(
      { email: user.email, metadata: { org_id: orgId } },
      { idempotencyKey: `customer-${orgId}` },
    );
    customerId = customer.id;
    // Users can't write subscriptions (RLS), so the link is stored with the service role.
    const { error } = await serviceClient()
      .from("subscriptions")
      .upsert({ org_id: orgId, stripe_customer_id: customerId }, { onConflict: "org_id" });
    if (error) return Response.json({ error: "could not link customer" }, { status: 500 });
  }

  const session = await stripe().checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    client_reference_id: orgId,
    metadata: { org_id: orgId },
    subscription_data: { metadata: { org_id: orgId } },
    line_items: [{ price: process.env.STRIPE_PRICE_ID!, quantity: 1 }],
    success_url: `${appUrl()}/?checkout=success`,
    cancel_url: `${appUrl()}/?checkout=cancelled`,
  });
  return Response.json({ url: session.url });
}
