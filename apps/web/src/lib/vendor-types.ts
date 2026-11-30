// Wire types for the vendor side: plans, sign-in, shop, payouts and subscription
// (.kiro/specs/stripe-email-auth/design.md, section 4). The storefront types live in ./types.ts.
// Shapes the design does not spell out are assumptions, listed in the hand-over notes of the conversion.

export type PlanId = 'starter' | 'pro' | 'business';

/** Integer minor units plus an ISO 4217 code (@selly/money). */
export interface PriceMoney {
  amount: number;
  currency: string;
}

export interface PlanPeriod {
  months: 1 | 3 | 12;
  price: PriceMoney;
  discount_pct: number;
}

export interface PlanLimits {
  products: number;
  agent_turns_per_month: number;
  drafts_per_month: number;
  voice_notes: boolean;
  email_alerts: boolean;
  powered_by_badge: boolean;
  embed_widget: boolean;
  support: 'help_pages' | 'two_working_days' | 'one_working_day';
}

export interface Plan {
  id: PlanId;
  name: string;
  monthly_price: PriceMoney;
  periods: PlanPeriod[];
  limits: PlanLimits;
}

export interface PlansResponse {
  data: Plan[];
  trial: { plan_id: PlanId; days: number };
  grace_days: number;
}

export interface SessionInfo {
  id: string;
  created_at: string;
  expires_at: string;
  step_up_expires_at: string | null;
}

export interface AccountSummary {
  id: string;
  email: string;
}

export interface VendorSummary {
  id: string;
  display_name: string;
  slug: string;
  status: 'active' | 'suspended';
}

/** Answer of signup, login and GET /auth/me. `vendor` is null for an account that has no shop yet. */
export interface AuthResponse {
  session: SessionInfo;
  account: AccountSummary;
  vendor: VendorSummary | null;
}

export type LiveBlocker =
  | 'payouts_missing'
  | 'payouts_restricted'
  | 'subscription_required'
  | 'subscription_suspended';

export interface Vendor {
  id: string;
  display_name: string;
  slug: string;
  contact_phone_e164: string | null;
  /** ISO 4217. Prices, orders and revenue are in this currency. */
  currency: string;
  /** True when core refuses a currency change (the shop already has a product). */
  currency_locked?: boolean;
  locale: string;
  status: 'active' | 'suspended';
  store_url: string;
  /** Online: a plan that is not suspended (the trial counts). Payouts are not needed to be seen. */
  live: boolean;
  /** Live with Stripe payouts active: customers can order. */
  accepting_orders: boolean;
  live_blockers: LiveBlocker[];
  created_at: string;
}

export interface VendorCreateRequest {
  display_name: string;
  slug: string;
  currency: string;
  contact_phone_e164?: string;
}

export type PayoutsState = 'not_started' | 'pending' | 'active' | 'restricted';

export interface PayoutsStatus {
  status: PayoutsState;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  requirements_due: string[];
}

export interface SubscriptionState {
  plan_id: PlanId;
  status: 'trialing' | 'active' | 'grace' | 'suspended';
  trial: boolean;
  /** A Stripe subscription pays for the plan: change plan, card and cancellation in the Customer Portal. */
  managed: boolean;
  /** Months in one billing period (1, 3 or 12); null on the free trial. */
  billing_months: 1 | 3 | 12 | null;
  /** Cancelled in the portal: the plan stops at current_period_end. */
  cancel_at_period_end: boolean;
  current_period_start: string;
  current_period_end: string;
  grace_ends_at: string | null;
}

export interface SubscriptionView {
  subscription: SubscriptionState | null;
  plan: Plan | null;
  actions: ('start_trial' | 'subscribe' | 'manage')[];
}
