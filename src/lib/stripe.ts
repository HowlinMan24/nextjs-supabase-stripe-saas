import Stripe from "stripe";

let client: Stripe | null = null;

export function stripe(): Stripe {
  if (client) return client;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set (see .env.example)");
  if (!key.startsWith("sk_test_") && process.env.ALLOW_LIVE_KEYS !== "true") {
    throw new Error("Refusing to run with a non-test Stripe key. This is a sample project.");
  }
  client = new Stripe(key);
  return client;
}

export const appUrl = () => process.env.APP_URL ?? "http://localhost:3000";
