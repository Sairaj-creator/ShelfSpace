import Stripe from 'stripe';

// Billing is optional: without STRIPE_SECRET_KEY the app still boots (useful for demos)
// and the billing endpoints report that billing is not configured.
export const isStripeConfigured = Boolean(process.env.STRIPE_SECRET_KEY);

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || 'sk_test_not_configured', {
  apiVersion: '2025-01-27.acacia' as any,
});
