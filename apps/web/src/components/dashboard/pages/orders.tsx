'use client';

// Orders. The vendor does not confirm an order: the customer pays it (architecture.md 4.4). What the vendor
// does is ship a paid order, or cancel one, with a refund made in the Stripe dashboard when it was paid.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { useT } from '../../lang';
import { useDashboard, useResource } from '../data';
import {
  fmtLongDate,
  fmtMoney,
  fmtTime,
  fmtWhen,
  formatOptions,
  itemsLine,
  ORDER_STATUS,
  orderBadge,
} from '../format';
import { ArrowLeft, MessageCircle, Search, ShoppingBag, TriangleAlert, Truck, X } from '../icons';
import type { OrderStatus, Page, VendorOrder } from '../types';
import { Badge, Empty, Failed, InfoRow, Loading, Modal, PageTitle, PanelHead } from '../ui';

const FILTERS: { value: '' | OrderStatus; label: [fr: string, en: string] }[] = [
  { value: '', label: ['Tous les statuts', 'All statuses'] },
  { value: 'paid', label: ['À expédier', 'To ship'] },
  { value: 'pending_payment', label: ['En attente de paiement', 'Awaiting payment'] },
  { value: 'fulfilled', label: ['Expédiées', 'Shipped'] },
  { value: 'expired', label: ['Expirées', 'Expired'] },
  { value: 'cancelled', label: ['Annulées', 'Cancelled'] },
];

export function Orders() {
  const t = useT();
  const router = useRouter();
  const { mutate } = useDashboard();
  const [status, setStatus] = useState<'' | OrderStatus>('');
  const [search, setSearch] = useState('');
  const orders = useResource<Page<VendorOrder>>(status ? `/orders?status=${status}` : '/orders');
  const [cancelling, setCancelling] = useState<VendorOrder | null>(null);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (orders.data?.data ?? []).filter(
      (o) =>
        !q ||
        `${o.number} ${o.customer.display_name} ${o.customer.email ?? ''} ${o.customer.phone_e164 ?? ''} ${itemsLine(o)}`
          .toLowerCase()
          .includes(q),
    );
  }, [orders.data, search]);

  return (
    <>
      <PageTitle
        eyebrow={t('Ventes · votre boutique', 'Sales · your shop')}
        title={t('Commandes', 'Orders')}
        description={t(
          'Chaque paiement client est versé sur votre compte Stripe. Expédiez les commandes payées.',
          'Every customer payment is paid out through your Stripe account. Ship the paid orders.',
        )}
      />
      <div className="toolbar">
        <label className="search-wrap">
          <Search size={15} />
          <input
            aria-label={t('Rechercher une commande', 'Search orders')}
            className="search"
            placeholder={t('Numéro, client, e-mail, article…', 'Number, customer, email, item…')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select
          className="select"
          aria-label={t('Filtrer les commandes', 'Filter orders')}
          value={status}
          onChange={(e) => setStatus(e.target.value as '' | OrderStatus)}
        >
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {t(...f.label)}
            </option>
          ))}
        </select>
      </div>
      {orders.error && !orders.data ? (
        <Failed error={orders.error} retry={orders.reload} />
      ) : !orders.data ? (
        <Loading />
      ) : (
        <div className="table-panel">
          <div className="table-scroll">
            <table className="data-table orders-table">
              <thead>
                <tr>
                  <th>{t('Commande', 'Order')}</th>
                  <th>{t('Client', 'Customer')}</th>
                  <th>{t('Articles', 'Items')}</th>
                  <th>{t('État', 'Status')}</th>
                  <th>{t('Livraison', 'Delivery')}</th>
                  <th style={{ textAlign: 'right' }}>Total</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown.map((o) => {
                  const b = orderBadge(o);
                  return (
                    <tr
                      key={o.id}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('button, a')) return;
                        router.push(`/app/orders/${o.id}`);
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <td>
                        <Link className="table-primary" href={`/app/orders/${o.id}`}>
                          {o.number}
                        </Link>
                        <div className="table-secondary">{fmtWhen(o.created_at)}</div>
                      </td>
                      <td>
                        <div className="table-primary">{o.customer.display_name}</div>
                        <div className="table-secondary">
                          {o.customer.email ?? o.customer.phone_e164 ?? '—'}
                        </div>
                      </td>
                      <td>{itemsLine(o)}</td>
                      <td>
                        <Badge tone={b.tone}>{b.label}</Badge>
                      </td>
                      <td>
                        {o.delivery.method === 'pickup'
                          ? t('Retrait', 'Pickup')
                          : (o.delivery.address_text ?? t('Livraison', 'Delivery'))}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="table-primary">{fmtMoney(o.total)}</div>
                      </td>
                      <td>
                        <div className="table-actions">
                          {o.status === 'paid' && (
                            <button
                              type="button"
                              className="button small olive"
                              onClick={() =>
                                mutate(
                                  `/orders/${o.id}/fulfill`,
                                  { method: 'PATCH', body: {} },
                                  t(
                                    `Commande ${o.number} marquée expédiée.`,
                                    `Order ${o.number} marked shipped.`,
                                  ),
                                ).catch(() => {})
                              }
                            >
                              <Truck size={13} /> {t('Expédiée', 'Shipped')}
                            </button>
                          )}
                          {(o.status === 'pending_payment' || o.status === 'paid') && (
                            <button
                              type="button"
                              className="button small ghost"
                              aria-label={t(
                                `Annuler la commande ${o.number}`,
                                `Cancel order ${o.number}`,
                              )}
                              title={t('Annuler', 'Cancel')}
                              onClick={() => setCancelling(o)}
                            >
                              <X size={14} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {shown.length === 0 && (
              <Empty
                icon={ShoppingBag}
                title={
                  orders.data.data.length
                    ? t('Aucune commande trouvée', 'No order found')
                    : t('Pas encore de commande', 'No orders yet')
                }
                text={
                  orders.data.data.length
                    ? t('Essayez un autre mot-clé ou statut.', 'Try another word or status.')
                    : t(
                        'Les commandes prises par l’assistant ou sur votre boutique arrivent ici.',
                        'Orders taken by the assistant or in your shop arrive here.',
                      )
                }
              />
            )}
          </div>
        </div>
      )}
      {cancelling && <CancelModal order={cancelling} onClose={() => setCancelling(null)} />}
    </>
  );
}

function CancelModal({ order, onClose }: { order: VendorOrder; onClose: () => void }) {
  const { mutate } = useDashboard();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const t = useT();
  return (
    <Modal title={t(`Annuler ${order.number}`, `Cancel ${order.number}`)} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await mutate(
              `/orders/${order.id}/cancel`,
              { method: 'POST', body: { reason: reason.trim() } },
              t(`Commande ${order.number} annulée.`, `Order ${order.number} cancelled.`),
            );
            onClose();
          } catch {
            setBusy(false);
          }
        }}
      >
        <p className="modal-copy">
          {order.status === 'paid'
            ? t(
                'Cette commande est payée. Selly ne rembourse pas : remboursez le client depuis votre tableau de bord Stripe. Le stock n’est pas remis automatiquement.',
                'This order is paid. Selly does not refund: refund the customer from your Stripe dashboard. The stock is not put back automatically.',
              )
            : t(
                'La commande et son paiement en attente sont annulés, et le stock réservé est libéré.',
                'The order and its pending payment are cancelled, and the reserved stock is released.',
              )}
        </p>
        <label className="form-label" htmlFor="cancel-reason">
          {t('Raison, visible par le client', 'Reason, shown to the customer')}
        </label>
        <input
          id="cancel-reason"
          className="form-control"
          required
          minLength={2}
          maxLength={300}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('Ex. Article en rupture', 'E.g. Out of stock')}
        />
        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose}>
            {t('Retour', 'Back')}
          </button>
          <button
            type="submit"
            className="button danger"
            disabled={busy || reason.trim().length < 2}
          >
            {t('Annuler la commande', 'Cancel the order')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function OrderDetail({ id }: { id: string }) {
  const t = useT();
  const { mutate } = useDashboard();
  const order = useResource<VendorOrder>(`/orders/${id}`);
  const [cancelling, setCancelling] = useState(false);
  const [note, setNote] = useState('');

  if (order.error && !order.data) return <Failed error={order.error} retry={order.reload} />;
  const o = order.data;
  if (!o) return <Loading rows={5} />;
  const b = orderBadge(o);
  const steps: [string, string | null][] = [
    [t('Commande créée', 'Order placed'), o.created_at],
    [t('Payée', 'Paid'), o.paid_at],
    [t('Expédiée', 'Shipped'), o.fulfilled_at],
    ...(o.cancelled_at
      ? ([[t('Annulée', 'Cancelled'), o.cancelled_at]] as [string, string][])
      : []),
  ];

  return (
    <>
      <Link href="/app/orders" className="text-link" style={{ marginBottom: 18 }}>
        <ArrowLeft size={13} /> {t('Toutes les commandes', 'All orders')}
      </Link>
      <PageTitle
        eyebrow={`${t('Commande', 'Order')} · ${fmtWhen(o.created_at)}`}
        title={
          <>
            {o.number} <em>{o.customer.display_name}</em>
          </>
        }
        description={<Badge tone={b.tone}>{b.label}</Badge>}
        action={
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {(o.status === 'pending_payment' || o.status === 'paid') && (
              <button type="button" className="button" onClick={() => setCancelling(true)}>
                {t('Annuler', 'Cancel')}
              </button>
            )}
          </div>
        }
      />
      {o.attention && (
        <div className="banner alert" role="alert">
          <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <TriangleAlert size={16} />
            {o.attention === 'paid_twice'
              ? t(
                  'Cette commande a été payée deux fois. Remboursez le second paiement depuis votre tableau de bord Stripe.',
                  'This order was paid twice. Refund the second payment from your Stripe dashboard.',
                )
              : t(
                  'Payée alors que le stock était parti. Remboursez le client depuis votre tableau de bord Stripe, ou réapprovisionnez.',
                  'Paid after the stock was gone. Refund the customer from your Stripe dashboard, or restock.',
                )}
          </span>
        </div>
      )}
      {o.status === 'paid' && (
        <section className="panel" style={{ marginBottom: 24 }}>
          <PanelHead
            title={t('À expédier', 'To ship')}
            sub={t(
              'Le client est prévenu dès que vous marquez la commande expédiée.',
              'The customer is told as soon as you mark the order shipped.',
            )}
          />
          <form
            className="chat-compose"
            style={{ borderTop: 0 }}
            onSubmit={(e) => {
              e.preventDefault();
              mutate(
                `/orders/${o.id}/fulfill`,
                { method: 'PATCH', body: note.trim() ? { note: note.trim() } : {} },
                t(`Commande ${o.number} marquée expédiée.`, `Order ${o.number} marked shipped.`),
              ).catch(() => {});
            }}
          >
            <input
              aria-label={t('Note pour le client (facultatif)', 'Note for the customer (optional)')}
              placeholder={t(
                'Note pour le client, facultatif : « Livreur en route, arrivée vers 16 h »',
                'Note for the customer, optional: “Courier on the way, there around 4 pm”',
              )}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <button type="submit" className="button olive">
              <Truck size={14} /> {t('Marquer expédiée', 'Mark shipped')}
            </button>
          </form>
        </section>
      )}
      <div className="page-grid">
        <section className="panel">
          <PanelHead
            title={t('Articles', 'Items')}
            sub={t(
              `${o.items.reduce((n, i) => n + i.quantity, 0)} article(s)`,
              `${o.items.reduce((n, i) => n + i.quantity, 0)} item(s)`,
            )}
          />
          <div className="info-list">
            {o.items.map((i) => (
              <InfoRow
                key={`${i.title}-${JSON.stringify(i.options)}`}
                label={
                  <>
                    {i.quantity} × {i.title}
                    {formatOptions(i.options) ? ` · ${formatOptions(i.options)}` : ''}
                  </>
                }
                value={fmtMoney({
                  amount: i.unit_price.amount * i.quantity,
                  currency: i.unit_price.currency,
                })}
              />
            ))}
            <InfoRow label={t('Sous-total', 'Subtotal')} value={fmtMoney(o.subtotal)} />
            <InfoRow
              label={t('Livraison', 'Delivery')}
              value={o.delivery_fee.amount ? fmtMoney(o.delivery_fee) : t('Offerte', 'Free')}
            />
            {o.discount.amount > 0 && (
              <InfoRow label={t('Remise', 'Discount')} value={`− ${fmtMoney(o.discount)}`} />
            )}
            <InfoRow label={t('Total', 'Total')} value={fmtMoney(o.total)} />
          </div>
        </section>
        <section className="panel">
          <PanelHead
            title={t('Client', 'Customer')}
            sub={
              o.channel === 'web'
                ? t('Commande passée sur votre boutique', 'Ordered in your shop')
                : `Via ${o.channel}`
            }
          />
          <div className="info-list">
            <InfoRow label={t('Nom', 'Name')} value={o.customer.display_name} />
            <InfoRow
              label="Email"
              value={
                o.customer.email ? (
                  <a href={`mailto:${o.customer.email}`}>{o.customer.email}</a>
                ) : (
                  '—'
                )
              }
            />
            <InfoRow
              label={t('Téléphone', 'Phone')}
              value={
                o.customer.phone_e164 ? (
                  <a href={`tel:${o.customer.phone_e164}`}>{o.customer.phone_e164}</a>
                ) : (
                  '—'
                )
              }
            />
            <InfoRow
              label={t('Mode', 'Method')}
              value={
                o.delivery.method === 'pickup'
                  ? t('Retrait en boutique', 'Pickup at the shop')
                  : t('Livraison', 'Delivery')
              }
            />
            {o.delivery.address_text && (
              <InfoRow label={t('Adresse', 'Address')} value={o.delivery.address_text} />
            )}
            {o.delivery.note && <InfoRow label={t('Note', 'Note')} value={o.delivery.note} />}
            {o.conversation_id && (
              <InfoRow
                label={t('Discussion', 'Chat')}
                value={
                  <Link className="text-link" href={`/app/conversations/${o.conversation_id}`}>
                    <MessageCircle size={12} /> {t('Ouvrir', 'Open')}
                  </Link>
                }
              />
            )}
          </div>
        </section>
        <section className="panel">
          <PanelHead title={t('Suivi', 'Progress')} sub={ORDER_STATUS[o.status].label} />
          <div className="info-list">
            {steps.map(([label, at]) => (
              <InfoRow
                key={label}
                label={label}
                value={
                  at
                    ? `${fmtLongDate(at)}, ${fmtTime(at)}`
                    : o.status === 'pending_payment' && label === t('Payée', 'Paid')
                      ? t(`Avant ${fmtTime(o.expires_at)}`, `Before ${fmtTime(o.expires_at)}`)
                      : '—'
                }
              />
            ))}
            {o.cancel_reason && <InfoRow label={t('Raison', 'Reason')} value={o.cancel_reason} />}
          </div>
        </section>
        <section className="panel">
          <PanelHead
            title={t('Paiement', 'Payment')}
            sub={t('Par carte, avec Stripe', 'By card, through Stripe')}
          />
          <div
            style={{ padding: '18px 22px', fontSize: 13, lineHeight: 1.65, color: 'var(--ink-70)' }}
          >
            {o.paid_at
              ? t(
                  `${fmtMoney(o.total)} reçus le ${fmtLongDate(o.paid_at)}. Pour vérifier ou rembourser, utilisez votre tableau de bord Stripe : Selly ne déclenche ni remboursement ni transfert.`,
                  `${fmtMoney(o.total)} received on ${fmtLongDate(o.paid_at)}. To check or refund, use your Stripe dashboard: Selly does not issue refunds or transfers.`,
                )
              : o.status === 'pending_payment'
                ? t(
                    'Le client n’a pas encore payé. La page de paiement expire au bout d’un moment, et le stock réservé est alors libéré.',
                    'The customer has not paid yet. The payment page expires after a while, and the held stock is then released.',
                  )
                : t(
                    'Aucun paiement reçu pour cette commande.',
                    'No payment received for this order.',
                  )}
          </div>
        </section>
      </div>
      {cancelling && <CancelModal order={o} onClose={() => setCancelling(false)} />}
    </>
  );
}
