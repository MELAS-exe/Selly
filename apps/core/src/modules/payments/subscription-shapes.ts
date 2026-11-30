// Stripe Billing objects as core reads them (Subscription, Invoice), and builders that make the same shapes for the
// fake provider and the tests. Stripe API 2025-03-31.basil and later: the billing period lives on the subscription
// items and the invoice lines, and an invoice points at its subscription through `parent.subscription_details`.
// The older top-level fields are read too.
import type { RemoteSubscriptionStatus, SubscriptionSnapshot } from './provider';

type Raw = Record<string, unknown>;

const rec = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof rec(v).id === 'string' ? (rec(v).id as string) : undefined;
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const date = (v: unknown): Date | undefined =>
  typeof v === 'number' ? new Date(v * 1000) : undefined;
const meta = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(rec(v))) if (typeof x === 'string') out[k] = x;
  return out;
};

/** A Stripe Subscription (from the API or from an event's `data.object`). */
export function parseSubscription(raw: unknown): SubscriptionSnapshot {
  const s = rec(raw);
  const item = rec((rec(s.items).data as unknown[] | undefined)?.[0]);
  const price = rec(item.price);
  const recurring = rec(price.recurring);
  const interval =
    recurring.interval === 'year' ? 'year' : recurring.interval ? 'month' : undefined;
  return {
    id: str(s.id) as string,
    customerId: str(s.customer),
    status: (s.status as RemoteSubscriptionStatus) ?? 'incomplete',
    amount: num(price.unit_amount),
    currency: typeof price.currency === 'string' ? price.currency.toUpperCase() : undefined,
    interval,
    intervalCount: num(recurring.interval_count),
    currentPeriodStart: date(item.current_period_start ?? s.current_period_start),
    currentPeriodEnd: date(item.current_period_end ?? s.current_period_end),
    cancelAtPeriodEnd: s.cancel_at_period_end === true,
    endedAt: date(s.ended_at),
    metadata: meta(s.metadata),
  };
}

export interface InvoiceSnapshot {
  id: string;
  subscriptionId: string | undefined;
  customerId: string | undefined;
  /** Metadata of the subscription at the time of the invoice (what Selly put in subscription_data.metadata). */
  metadata: Record<string, string>;
  /** Before discounts and tax: the price of the plan for the period. */
  subtotal: number;
  amountPaid: number;
  amountDue: number;
  currency: string;
  hostedInvoiceUrl: string | undefined;
  invoicePdf: string | undefined;
  periodStart: Date | undefined;
  periodEnd: Date | undefined;
  paidAt: Date | undefined;
  createdAt: Date | undefined;
}

/** A Stripe Invoice (`data.object` of invoice.paid and invoice.payment_failed). */
export function parseInvoice(raw: unknown): InvoiceSnapshot {
  const i = rec(raw);
  const details = rec(rec(i.parent).subscription_details);
  const lines = ((rec(i.lines).data as unknown[] | undefined) ?? []).map(rec);
  // The line that bills the subscription: the one whose period ends last.
  const line = lines
    .filter((l) => typeof rec(l.period).end === 'number')
    .sort((a, b) => (rec(b.period).end as number) - (rec(a.period).end as number))[0];
  return {
    id: str(i.id) as string,
    subscriptionId: str(details.subscription) ?? str(i.subscription),
    customerId: str(i.customer),
    metadata: {
      ...meta(i.subscription_details && rec(i.subscription_details).metadata),
      ...meta(details.metadata),
    },
    subtotal: num(i.subtotal) ?? 0,
    amountPaid: num(i.amount_paid) ?? 0,
    amountDue: num(i.amount_due) ?? 0,
    currency: typeof i.currency === 'string' ? i.currency.toUpperCase() : '',
    hostedInvoiceUrl: typeof i.hosted_invoice_url === 'string' ? i.hosted_invoice_url : undefined,
    invoicePdf: typeof i.invoice_pdf === 'string' ? i.invoice_pdf : undefined,
    periodStart: date(rec(line?.period).start),
    periodEnd: date(rec(line?.period).end),
    paidAt: date(rec(i.status_transitions).paid_at),
    createdAt: date(i.created),
  };
}

// ---------------------------------------------------------------------------------------------- builders

const secs = (d: Date) => Math.floor(d.getTime() / 1000);

export interface SubscriptionShape {
  id: string;
  customer: string;
  status: RemoteSubscriptionStatus;
  amount: number;
  currency: string;
  months: number;
  periodStart: Date;
  periodEnd: Date;
  cancelAtPeriodEnd?: boolean;
  endedAt?: Date;
  metadata: Record<string, string>;
}

/** A Stripe Subscription object, as a webhook or `subscriptions.retrieve` returns it. */
export function subscriptionObject(s: SubscriptionShape) {
  const year = s.months === 12;
  return {
    id: s.id,
    object: 'subscription',
    customer: s.customer,
    status: s.status,
    cancel_at_period_end: s.cancelAtPeriodEnd ?? false,
    ended_at: s.endedAt ? secs(s.endedAt) : null,
    metadata: s.metadata,
    items: {
      object: 'list',
      data: [
        {
          id: `si_${s.id}`,
          current_period_start: secs(s.periodStart),
          current_period_end: secs(s.periodEnd),
          price: {
            unit_amount: s.amount,
            currency: s.currency.toLowerCase(),
            recurring: { interval: year ? 'year' : 'month', interval_count: year ? 1 : s.months },
          },
        },
      ],
    },
  };
}

export interface InvoiceShape {
  id: string;
  customer: string;
  subscription: string;
  metadata: Record<string, string>;
  subtotal: number;
  amountPaid: number;
  amountDue?: number;
  currency: string;
  periodStart: Date;
  periodEnd: Date;
  paid: boolean;
  at: Date;
}

/** A Stripe Invoice object of a subscription cycle. */
export function invoiceObject(i: InvoiceShape) {
  return {
    id: i.id,
    object: 'invoice',
    customer: i.customer,
    created: secs(i.at),
    currency: i.currency.toLowerCase(),
    subtotal: i.subtotal,
    total: i.amountPaid || i.subtotal,
    amount_paid: i.paid ? i.amountPaid : 0,
    amount_due: i.amountDue ?? i.amountPaid,
    status: i.paid ? 'paid' : 'open',
    hosted_invoice_url: `https://invoice.stripe.test/i/${i.id}`,
    invoice_pdf: `https://pay.stripe.test/invoice/${i.id}/pdf`,
    status_transitions: { paid_at: i.paid ? secs(i.at) : null },
    parent: {
      type: 'subscription_details',
      subscription_details: { subscription: i.subscription, metadata: i.metadata },
    },
    lines: {
      object: 'list',
      data: [
        { amount: i.subtotal, period: { start: secs(i.periodStart), end: secs(i.periodEnd) } },
      ],
    },
  };
}
