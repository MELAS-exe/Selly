// Wire types of the vendor dashboard (.kiro/specs/stripe-email-auth/design.md). Shared ones come from lib/: storefront
// types, the chat widget's message, and the shop, payouts and plans.
import type { ChatMessage } from '@/lib/chat-types';
import type { Image, Options, OrderStatus } from '@/lib/types';
import type {
  PayoutsStatus,
  Plan,
  PlanId,
  PriceMoney,
  SubscriptionState,
  Vendor as VendorBase,
} from '@/lib/vendor-types';

/** Integer minor units plus an ISO 4217 code. */
export type Money = PriceMoney;

export type { ChatMessage, Image, Options, OrderStatus, PayoutsStatus, Plan, PlanId };

import type { HeroTexts } from '@/lib/hero';

export interface Branding {
  logo_key: string | null;
  logo_url: string | null;
  primary_color: string;
  accent_color: string;
  background_color?: string | null;
  banner: {
    text: string;
    href: string | null;
    image_key?: string | null;
    image_url?: string | null;
  } | null;
  hero?: HeroTexts;
}

export interface DeliveryZone {
  id: string;
  label: string;
  fee: Money;
}

export interface Vendor extends VendorBase {
  settings: {
    currency?: string;
    delivery?: {
      zones: DeliveryZone[];
      pickup: { available: boolean; address_text: string | null };
    };
    hours?: { days: string; open: string; close: string }[];
    policies?: { returns?: string; payment?: string };
    agent: {
      enabled: boolean;
      tone: 'friendly' | 'formal';
      negotiation?: { mode: 'fixed' | 'allow'; max_discount_pct: number };
      keep_logs?: boolean;
    };
    alerts: {
      web_push: boolean;
      /** address: confirmed, gets alerts; pending_address: waiting for its code. */
      email?: { enabled: boolean; address: string | null; pending_address: string | null };
    };
    branding?: Branding;
  };
}

export interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

export interface VendorOrder {
  id: string;
  number: string;
  status: OrderStatus;
  attention: 'paid_without_stock' | 'paid_twice' | null;
  channel: 'web' | 'whatsapp' | 'instagram';
  customer: { display_name: string; phone_e164: string | null; email?: string | null };
  items: { title: string; options: Options; quantity: number; unit_price: Money }[];
  subtotal: Money;
  delivery_fee: Money;
  discount: Money;
  total: Money;
  delivery: {
    method: 'delivery' | 'pickup';
    zone_id: string | null;
    address_text: string | null;
    note: string | null;
  };
  conversation_id: string | null;
  expires_at: string;
  paid_at: string | null;
  fulfilled_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  created_at: string;
}

export type ConversationMode = 'bot' | 'human' | 'paused';

export interface ConversationSummary {
  id: string;
  channel: 'web' | 'whatsapp' | 'instagram';
  customer_label: string;
  mode: ConversationMode;
  human_until: string | null;
  unread_count: number;
  order_number: string | null;
  last_message: {
    author: 'customer' | 'agent' | 'vendor' | 'system';
    text: string | null;
    created_at: string;
  };
  created_at: string;
}

export interface VendorVariant {
  id: string;
  sku: string | null;
  options: Options;
  price_override: Money | null;
  on_hand: number;
  reserved: number;
  available: number;
}

export interface VendorProduct {
  id: string;
  title: string;
  description: string;
  category_id: string | null;
  price: Money;
  status: 'active' | 'hidden' | 'archived';
  /** storage_key: sent back in image_keys to keep the photo when the product is edited. */
  images: (Image & { storage_key: string })[];
  variants: VendorVariant[];
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  position: number;
}

/** One field the vision model read, with how sure it is and where it came from. */
export interface Extracted<T> {
  value: T;
  confidence: number;
  from: 'text' | 'image' | 'price_tag' | 'inferred';
}

export interface Draft {
  id: string;
  status: 'processing' | 'needs_review' | 'confirmed' | 'discarded' | 'failed';
  source: 'dashboard' | 'assistant';
  image_keys: string[];
  input_text: string | null;
  extracted: {
    title?: Extracted<string>;
    description?: Extracted<string>;
    category?: Extracted<string>;
    price?: Extracted<Money>;
    variants?: { options: Options; on_hand?: number }[];
  } | null;
  questions: { id: string; text: string; choices: string[] }[];
  matches: { product_id: string; title: string; similarity: number }[];
  created_at: string;
  confirmed_at: string | null;
}

export interface Usage {
  used: number;
  limit: number;
  remaining: number;
}

export interface SubscriptionView {
  subscription: SubscriptionState | null;
  plan: Plan | null;
  usage: { products: Usage; agent_turns: Usage; drafts: Usage };
  actions: ('start_trial' | 'subscribe' | 'manage')[];
}

/** One Stripe invoice of the plan (GET /vendors/me/subscription/payments). */
export interface SubscriptionPayment {
  id: string;
  status: 'paid' | 'failed';
  plan_id: PlanId;
  months: number;
  /** The plan price for the period, before discounts and tax. */
  list_price: Money;
  /** What Stripe charged. */
  amount: Money;
  created_at: string;
  paid_at: string | null;
  covers: { from: string; to: string };
  /** Stripe's hosted invoice page and PDF. */
  invoice_url: string | null;
  invoice_pdf: string | null;
}

export type DashboardPeriod = 'today' | '7d' | '30d' | 'year';

export interface DashboardMetrics {
  period: DashboardPeriod;
  orders: { created: number; paid: number; fulfilled: number; pending: number; expired: number };
  /** Paid sales in the shop's currency, minor units. */
  revenue: Money;
  revenue_previous: Money;
  low_stock: { variant_id: string; title: string; options: Options; available: number }[];
  chats_waiting: number;
  agent_turns: number;
  series: { date: string; orders: number; revenue: number }[];
}

export interface Upload {
  storage_key: string;
  upload_url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expires_at: string;
}
