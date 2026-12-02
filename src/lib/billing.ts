import type Stripe from "stripe";

export interface SubscriptionRow {
  stripe_customer_id: string;
  stripe_subscription_id: string;
  status: string;
  price_id: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  updated_at: string;
}

/** Statuses that unlock paid features. past_due keeps access while Stripe retries the card. */
export const PAID_STATUSES = new Set(["active", "trialing", "past_due"]);
export const hasPaidAccess = (status: string | null | undefined) => !!status && PAID_STATUSES.has(status);

const idOf = (x: string | { id: string } | null | undefined) => (x ? (typeof x === "string" ? x : x.id) : null);

/**
 * Maps a Stripe subscription to our row.
 * In current Stripe API versions current_period_end lives on each subscription item, not on the subscription,
 * so we take the latest item period end.
 */
export function subscriptionRow(sub: Stripe.Subscription, eventCreated: number): SubscriptionRow {
  const items = sub.items?.data ?? [];
  const periodEnd = items.reduce<number | null>((max, i) => (i.current_period_end && (!max || i.current_period_end > max) ? i.current_period_end : max), null);
  return {
    stripe_customer_id: idOf(sub.customer)!,
    stripe_subscription_id: sub.id,
    status: sub.status,
    price_id: items[0]?.price?.id ?? null,
    current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    cancel_at_period_end: !!sub.cancel_at_period_end,
    updated_at: new Date(eventCreated * 1000).toISOString(),
  };
}

/** Stripe does not guarantee delivery order. Never let an older event overwrite newer state. */
export function isStale(existingUpdatedAt: string | null | undefined, eventCreated: number): boolean {
  if (!existingUpdatedAt) return false;
  return new Date(existingUpdatedAt).getTime() > eventCreated * 1000;
}

export interface BillingRepo {
  /** true if this event id was already applied */
  seen(eventId: string): Promise<boolean>;
  markSeen(eventId: string, type: string): Promise<void>;
  /** link a Stripe customer to an org (from checkout.session.completed metadata) */
  linkCustomer(orgId: string, customerId: string): Promise<void>;
  getByCustomer(customerId: string): Promise<{ org_id: string; updated_at: string | null } | null>;
  updateByCustomer(row: SubscriptionRow): Promise<void>;
}

export type ApplyResult = "applied" | "duplicate" | "stale" | "ignored" | "retry";

/**
 * Applies a verified Stripe event. Order of operations matters:
 * state is written first and the event is marked seen last, so a crash in between means the event is
 * retried, and re-applying it is harmless because rows are set from Stripe's full object, not incremented.
 */
export async function applyStripeEvent(event: Stripe.Event, repo: BillingRepo): Promise<ApplyResult> {
  if (await repo.seen(event.id)) return "duplicate";

  let result: ApplyResult = "ignored";
  switch (event.type) {
    case "checkout.session.completed": {
      const s = event.data.object as Stripe.Checkout.Session;
      const orgId = s.metadata?.org_id ?? s.client_reference_id;
      const customer = idOf(s.customer);
      if (s.mode !== "subscription" || !orgId || !customer) break;
      await repo.linkCustomer(orgId, customer);
      result = "applied";
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      const row = subscriptionRow(sub, event.created);
      const existing = await repo.getByCustomer(row.stripe_customer_id);
      if (!existing) {
        result = "retry"; // subscription event beat checkout.session.completed; Stripe will retry
        return result;
      }
      if (isStale(existing.updated_at, event.created)) {
        result = "stale";
        break;
      }
      await repo.updateByCustomer(row);
      result = "applied";
      break;
    }
  }
  await repo.markSeen(event.id, event.type);
  return result;
}
