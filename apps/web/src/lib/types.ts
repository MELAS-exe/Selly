// Response shapes from docs/api.json, limited to what the web app reads.
// Keep in step with the contract; @selly/contracts will replace these once it exports them.

/** Integer minor units plus an ISO 4217 code (design.md section 2). */
export interface Money {
  amount: number;
  currency: string;
}

export type Availability = 'in_stock' | 'low' | 'out_of_stock';
export type Options = Record<string, string>;

export interface Image {
  url: string;
  width: number;
  height: number;
  dominant: string;
}

export interface ProductSummary {
  id: string;
  slug: string;
  title: string;
  price: Money;
  image: Image | null;
  availability: Availability;
  options: Record<string, string[]>;
  category_id: string | null;
}

export interface PublicVariant {
  id: string;
  options: Options;
  price: Money;
  availability: Availability;
  available: number | null;
}

export interface ProductDetail {
  id: string;
  slug: string;
  title: string;
  description: string;
  category_id: string | null;
  price: Money;
  images: Image[];
  availability: Availability;
  options: Record<string, string[]>;
  variants: PublicVariant[];
  url: string;
}

export interface DeliveryZone {
  id: string;
  label: string;
  fee: Money;
}

export interface CategorySummary {
  id: string;
  name: string;
  slug: string;
}

import type { HeroTexts } from './hero';

export interface Branding {
  logo_url: string | null;
  primary_color: string;
  accent_color: string;
  /** null: Selly paper. Missing on an older core. */
  background_color?: string | null;
  /** image_url: missing on an older core. */
  banner: { text: string; href: string | null; image_url?: string | null } | null;
  /** Missing on an older core. */
  hero?: HeroTexts;
}

export interface StorePublic {
  slug: string;
  display_name: string;
  status: string;
  /** E.164, shown as a "Message the shop" action. */
  contact_phone_e164: string | null;
  locale: string;
  /** The shop's ISO 4217 currency. Prices carry their own currency too. */
  currency: string;
  delivery: {
    zones: DeliveryZone[];
    pickup: { available: boolean; address_text: string | null };
  };
  hours: { days: string; open: string; close: string }[];
  branding: Branding;
  categories: CategorySummary[];
  chat: { enabled: boolean; reason: string | null };
  /** Missing on an older core: treat as open. */
  ordering?: { enabled: boolean; reason: 'store_paused' | 'payments_unavailable' | null };
  powered_by_badge: boolean;
}

export interface StorePage {
  /** The shop is not published and this is its owner: show everything, with the preview notice. */
  preview?: true;
  store: StorePublic;
  products: ProductSummary[];
  next_cursor: string | null;
}

export interface QuoteLine {
  variant_id: string;
  title: string;
  options: Options;
  quantity: number;
  unit_price: Money;
  line_total: Money;
}

export interface CartQuote {
  lines: QuoteLine[];
  subtotal: Money;
  delivery_fee: Money;
  discount: Money;
  total: Money;
}

export type OrderStatus = 'pending_payment' | 'paid' | 'fulfilled' | 'cancelled' | 'expired';
export type PaymentStatus = 'pending' | 'paid' | 'expired' | 'cancelled';

/** payment of the checkout view (design.md section 4). */
export interface PaymentView {
  status: PaymentStatus;
  checkout_url: string | null;
  expires_at?: string | null;
}

/** POST /checkout/{token}/session */
export interface CheckoutSession {
  checkout_url: string;
  expires_at: string;
  payment_id: string;
}

export interface OrderView {
  id: string;
  number: string;
  status: OrderStatus;
  public_token: string;
  items: { title: string; options: Options; quantity: number; unit_price: Money }[];
  subtotal: Money;
  delivery_fee: Money;
  discount: Money;
  total: Money;
  customer_email?: string | null;
  expires_at: string;
  paid_at: string | null;
  fulfilled_at: string | null;
}

export interface CheckoutView {
  order: OrderView;
  payment: PaymentView | null;
  store: { slug: string; display_name: string; contact_phone_e164: string | null };
}

export interface OrderCreated {
  order: OrderView;
  checkout_url: string;
}

/** RFC 9457 problem details, with the stable code (design.md section 4). */
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  errors?: Record<string, unknown>[];
}

// GET /api/v1/plans (design.md sections 1 and 4): prices are minor units plus a currency, no rate.
export interface PublicPlanPeriod {
  months: 1 | 3 | 12;
  price: Money;
  discount_pct: number;
}

export interface PublicPlan {
  id: 'starter' | 'pro' | 'business';
  name: string;
  monthly_price: Money;
  periods: PublicPlanPeriod[];
  limits: {
    products: number;
    agent_turns_per_month: number;
    drafts_per_month: number;
    voice_notes: boolean;
    email_alerts: boolean;
    powered_by_badge: boolean;
    embed_widget: boolean;
    support: 'help_pages' | 'two_working_days' | 'one_working_day';
  };
}

export interface PublicPlansResponse {
  data: PublicPlan[];
  trial: { plan_id: PublicPlan['id']; days: number };
  grace_days: number;
}
