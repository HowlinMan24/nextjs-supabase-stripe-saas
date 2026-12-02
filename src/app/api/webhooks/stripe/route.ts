import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { applyStripeEvent } from "@/lib/billing";
import { supabaseBillingRepo } from "@/lib/supabase";

/** Raw body + signature check, then idempotent, order-safe application of the event. */
export async function POST(request: Request) {
  const payload = await request.text();
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });

  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(payload, signature, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }

  try {
    const result = await applyStripeEvent(event, supabaseBillingRepo());
    return Response.json({ result }, { status: result === "retry" ? 500 : 200 });
  } catch (e) {
    console.error("webhook failed", event.id, e);
    return new Response("Webhook handler error", { status: 500 }); // Stripe retries with backoff
  }
}
