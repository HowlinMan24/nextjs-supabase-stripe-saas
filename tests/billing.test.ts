import { describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { applyStripeEvent, hasPaidAccess, isStale, subscriptionRow, type BillingRepo, type SubscriptionRow } from "../src/lib/billing";

function memoryRepo() {
  const seen = new Set<string>();
  type Stored = Omit<Partial<SubscriptionRow>, "updated_at"> & { updated_at: string | null };
  const subs = new Map<string, { org_id: string; row: Stored }>();
  const repo: BillingRepo = {
    seen: async (id) => seen.has(id),
    markSeen: async (id) => void seen.add(id),
    linkCustomer: async (org_id, customer) => void subs.set(customer, { org_id, row: { updated_at: null } }),
    getByCustomer: async (c) => (subs.has(c) ? { org_id: subs.get(c)!.org_id, updated_at: subs.get(c)!.row.updated_at } : null),
    updateByCustomer: async (row) => void (subs.get(row.stripe_customer_id)!.row = row),
  };
  return { repo, subs, seen };
}

const sub = (status: string, periodEnd = 1_800_000_000) =>
  ({
    id: "sub_1",
    customer: "cus_1",
    status,
    cancel_at_period_end: false,
    items: { data: [{ current_period_end: periodEnd, price: { id: "price_pro" } }] },
  }) as unknown as Stripe.Subscription;

const event = (id: string, type: string, object: unknown, created: number) =>
  ({ id, type, created, data: { object } }) as unknown as Stripe.Event;

const checkout = event(
  "evt_cs",
  "checkout.session.completed",
  { mode: "subscription", customer: "cus_1", metadata: { org_id: "org_1" } },
  1000,
);

describe("billing webhook", () => {
  it("links the customer to the org, then applies the subscription", async () => {
    const { repo, subs } = memoryRepo();
    expect(await applyStripeEvent(checkout, repo)).toBe("applied");
    expect(await applyStripeEvent(event("evt_1", "customer.subscription.created", sub("active"), 1001), repo)).toBe("applied");
    expect(subs.get("cus_1")!.row).toMatchObject({ status: "active", price_id: "price_pro" });
  });

  it("ignores a duplicate delivery", async () => {
    const { repo } = memoryRepo();
    await applyStripeEvent(checkout, repo);
    expect(await applyStripeEvent(checkout, repo)).toBe("duplicate");
  });

  it("asks for a retry when the subscription event arrives before checkout completes", async () => {
    const { repo, seen } = memoryRepo();
    expect(await applyStripeEvent(event("evt_early", "customer.subscription.created", sub("active"), 1001), repo)).toBe("retry");
    expect(seen.has("evt_early")).toBe(false);
  });

  it("does not let an older event overwrite a newer cancellation", async () => {
    const { repo, subs } = memoryRepo();
    await applyStripeEvent(checkout, repo);
    await applyStripeEvent(event("evt_cancel", "customer.subscription.deleted", sub("canceled"), 2000), repo);
    expect(await applyStripeEvent(event("evt_old", "customer.subscription.updated", sub("active"), 1500), repo)).toBe("stale");
    expect(subs.get("cus_1")!.row.status).toBe("canceled");
  });
});

describe("subscription mapping and access", () => {
  it("reads the period end from subscription items (current Stripe API)", () => {
    const row = subscriptionRow(sub("active", 1_800_000_000), 1);
    expect(row.current_period_end).toBe(new Date(1_800_000_000 * 1000).toISOString());
  });

  it("only paid-like statuses unlock features", () => {
    expect(hasPaidAccess("active")).toBe(true);
    expect(hasPaidAccess("past_due")).toBe(true);
    expect(hasPaidAccess("canceled")).toBe(false);
    expect(hasPaidAccess("incomplete")).toBe(false);
    expect(hasPaidAccess(null)).toBe(false);
  });

  it("detects stale events", () => {
    expect(isStale(new Date(2000_000).toISOString(), 1000)).toBe(true);
    expect(isStale(null, 1000)).toBe(false);
  });
});
