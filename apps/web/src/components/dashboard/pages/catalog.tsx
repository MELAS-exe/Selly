'use client';

// Catalog: products with their variants (size, colour) and stock. Available = on hand − reserved by orders
// waiting for payment (architecture.md 4.6); − and + change what is on hand, never below what is reserved.

import { currencyExponent, toDecimal, toMinor } from '@selly/money';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/browser-api';
import { useT } from '../../lang';
import { newKey, uploadImages, useDashboard, useResource } from '../data';
import { fmtMoney, formatOptions } from '../format';
import { Camera, Eye, ImagePlus, Minus, Package, Pencil, Plus, Search, X } from '../icons';
import { openSelly } from '../selly-assistant';
import type { Category, Page, VendorProduct } from '../types';
import { Badge, Empty, Failed, Loading, Modal, PageTitle } from '../ui';
import { PendingDrafts } from './drafts';

export function Catalog() {
  const t = useT();
  const { mutate } = useDashboard();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<VendorProduct | null>(null);
  const [managing, setManaging] = useState(false);
  const products = useResource<Page<VendorProduct>>(
    search.trim() ? `/inventory?q=${encodeURIComponent(search.trim())}` : '/inventory',
  );
  const categories = useResource<{ data: Category[] }>('/vendors/me/categories');
  const cats = categories.data?.data ?? [];
  const catName = (id: string | null) =>
    cats.find((c) => c.id === id)?.name ?? t('Sans catégorie', 'No category');
  const shown = (products.data?.data ?? []).filter(
    (p) => p.status !== 'archived' && (!category || p.category_id === category),
  );

  const adjust = (variantId: string, delta: number) =>
    mutate(`/inventory/variants/${variantId}/adjustments`, {
      method: 'POST',
      body: { delta, reason: delta > 0 ? 'restock' : 'adjustment' },
    }).catch(() => {});

  return (
    <>
      <PageTitle
        eyebrow={t('Votre boutique · inventaire', 'Your shop · inventory')}
        title={t('Catalogue', 'Catalog')}
        description={t(
          'Le stock disponible tient compte des articles réservés par les commandes en attente de paiement.',
          'Available stock accounts for items held by orders that are awaiting payment.',
        )}
        action={
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="button" onClick={() => openSelly({ photo: true })}>
              <ImagePlus size={15} /> {t('Depuis une photo', 'From a photo')}
            </button>
            <button type="button" className="button primary" onClick={() => setAdding(true)}>
              <Plus size={15} /> {t('Nouveau produit', 'New product')}
            </button>
          </div>
        }
      />
      <div className="toolbar">
        <label className="search-wrap">
          <Search size={15} />
          <input
            className="search"
            aria-label={t('Rechercher dans le catalogue', 'Search the catalog')}
            placeholder={t('Chercher un produit…', 'Search for a product…')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {cats.length > 0 && (
          <select
            className="select"
            aria-label={t('Filtrer par catégorie', 'Filter by category')}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">{t('Toutes les catégories', 'All categories')}</option>
            {cats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="button small" onClick={() => setManaging(true)}>
          <Plus size={12} /> {t('Catégories', 'Categories')}
        </button>
        <span className="demo-chip">
          {shown.length} {shown.length > 1 ? t('produits', 'products') : t('produit', 'product')}
        </span>
      </div>
      <PendingDrafts />
      {products.error && !products.data ? (
        <Failed error={products.error} retry={products.reload} />
      ) : !products.data ? (
        <Loading />
      ) : shown.length === 0 ? (
        <div className="panel">
          <Empty
            icon={Package}
            title={
              products.data.data.length
                ? t('Aucun produit correspondant', 'No matching product')
                : t('Catalogue vide', 'Empty catalog')
            }
            text={
              products.data.data.length
                ? t('Essayez une autre recherche ou catégorie.', 'Try another search or category.')
                : t(
                    'Ajoutez votre premier produit, ou prenez-le en photo : Selly prépare la fiche.',
                    'Add your first product, or take a photo of it: Selly prepares the listing.',
                  )
            }
          />
        </div>
      ) : (
        <div className="product-grid">
          {shown.map((p) => (
            <article className="product-card" key={p.id}>
              <div className={`product-art ${p.images[0] ? '' : 'no-image'}`}>
                {p.images[0] ? (
                  <img
                    src={p.images[0].url}
                    alt=""
                    loading="lazy"
                    style={{ background: p.images[0].dominant }}
                  />
                ) : (
                  <Package size={32} strokeWidth={1.2} />
                )}
                <span className="art-label">{catName(p.category_id)}</span>
                {p.status === 'hidden' && <Badge tone="muted">{t('Masqué', 'Hidden')}</Badge>}
              </div>
              <div className="product-info">
                <h3>{p.title}</h3>
                <p>{fmtMoney(p.price)}</p>
                <ul className="variant-list">
                  {p.variants.map((v) => (
                    <li key={v.id}>
                      <span>
                        {formatOptions(v.options) || t('Article unique', 'Single item')}
                        <span className="table-secondary" style={{ display: 'block' }}>
                          {v.reserved > 0
                            ? `${v.reserved} ${t(v.reserved > 1 ? 'réservés' : 'réservé', 'held')} · `
                            : ''}
                          {v.on_hand} {t('en stock', 'in stock')}
                        </span>
                      </span>
                      <span className="table-actions" style={{ alignItems: 'center' }}>
                        <button
                          type="button"
                          className="button small ghost"
                          aria-label={`${t('Retirer une unité', 'Remove one unit')}: ${p.title} ${formatOptions(v.options)}`}
                          disabled={v.on_hand <= v.reserved}
                          onClick={() => adjust(v.id, -1)}
                        >
                          <Minus size={12} />
                        </button>
                        <span
                          className={`qty ${v.available <= 3 ? 'low' : ''}`}
                          title={t('Disponibles', 'Available')}
                        >
                          {v.available}
                        </span>
                        <button
                          type="button"
                          className="button small ghost"
                          aria-label={`${t('Ajouter une unité', 'Add one unit')}: ${p.title} ${formatOptions(v.options)}`}
                          onClick={() => adjust(v.id, 1)}
                        >
                          <Plus size={12} />
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="product-meta">
                  <span className="table-secondary">
                    {p.variants.reduce((n, v) => n + v.available, 0)}{' '}
                    {t('disponibles', 'available')}
                  </span>
                  <button type="button" className="text-link" onClick={() => setEditing(p)}>
                    <Pencil size={12} /> {t('Modifier', 'Edit')}
                  </button>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() =>
                      mutate(
                        `/inventory/${p.id}`,
                        {
                          method: 'PATCH',
                          body: { status: p.status === 'hidden' ? 'active' : 'hidden' },
                        },
                        p.status === 'hidden'
                          ? t(`${p.title} est de nouveau visible.`, `${p.title} is visible again.`)
                          : t(
                              `${p.title} est masqué de la boutique.`,
                              `${p.title} is hidden from the shop.`,
                            ),
                      ).catch(() => {})
                    }
                  >
                    <Eye size={12} />{' '}
                    {p.status === 'hidden' ? t('Afficher', 'Show') : t('Masquer', 'Hide')}
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      {managing && (
        <Categories
          list={cats}
          onClose={() => setManaging(false)}
          onRemoved={(id) => id === category && setCategory('')}
        />
      )}
      {adding && <ProductForm categories={cats} onClose={() => setAdding(false)} />}
      {editing && (
        <ProductForm categories={cats} product={editing} onClose={() => setEditing(null)} />
      )}
    </>
  );
}

/** A photo in the form: one already on the product (its storage key), or a new file shown from memory. */
interface Pick {
  url: string;
  key?: string;
  file?: File;
}

/** "12.50" in a currency to minor units, or null when it is not a positive amount that currency can hold. */
function parsePrice(input: string, currency: string): number | null {
  try {
    const minor = toMinor(input.trim().replace(',', '.'), currency);
    return minor > 0 ? minor : null;
  } catch {
    return null;
  }
}

/**
 * Adds a product, or edits one (`product`). Editing sends what core's PATCH takes: name, price, category,
 * description and the photos, the kept ones by storage key and the new ones uploaded first. Stock and sizes stay
 * on the card (− and +), where each change is a ledger entry. Option names core accepts: lowercase letters and _
 * (drafts.ts), so "Sizes" become { size }.
 */
function ProductForm({
  categories,
  product,
  onClose,
}: {
  categories: Category[];
  product?: VendorProduct;
  onClose: () => void;
}) {
  const t = useT();
  const { mutate, request, flash, demo, vendor } = useDashboard();
  const editing = !!product;
  const currency = product?.price.currency ?? vendor?.currency ?? 'USD';
  const [title, setTitle] = useState(product?.title ?? '');
  const [price, setPrice] = useState(
    product ? toDecimal(product.price.amount, product.price.currency) : '',
  );
  const [category, setCategory] = useState(
    product ? (product.category_id ?? '') : (categories[0]?.id ?? ''),
  );
  const [description, setDescription] = useState(product?.description ?? '');
  const [sizes, setSizes] = useState('');
  const [stock, setStock] = useState('1');
  const [busy, setBusy] = useState(false);
  const [photos, setPhotos] = useState<Pick[]>(
    product?.images.map((i) => ({ url: i.url, key: i.storage_key })) ?? [],
  );
  // One key per opened form: a double tap or a retry never creates the product twice. The photos already sent keep
  // their storage key, so a retry sends the same request.
  const [key] = useState(newKey);
  const sent = useRef(new Map<File, string>());
  const picker = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => {
      for (const p of photos) if (p.file) URL.revokeObjectURL(p.url);
    },
    [photos],
  );

  const sizeList = sizes
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const minor = parsePrice(price, currency);
  const priceInvalid = price.trim() !== '' && minor === null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (minor === null) return;
    setBusy(true);
    try {
      const imageKeys: string[] = [];
      for (const p of photos) {
        let k = p.key ?? (p.file ? sent.current.get(p.file) : undefined);
        if (!k && p.file && !demo) {
          k = (await uploadImages(request, [p.file]))[0];
          if (k) sent.current.set(p.file, k);
        }
        if (k) imageKeys.push(k);
      }
      const fields = {
        title: title.trim(),
        price: { amount: minor, currency },
      };
      if (product) {
        await mutate(
          `/inventory/${product.id}`,
          {
            method: 'PATCH',
            body: {
              ...fields,
              description: description.trim(),
              category_id: category || null,
              image_keys: imageKeys,
            },
          },
          t(`${title.trim()} mis à jour.`, `${title.trim()} updated.`),
        );
      } else {
        const onHand = Math.max(0, Number(stock) || 0);
        await mutate(
          '/inventory',
          {
            method: 'POST',
            idempotencyKey: key,
            body: {
              ...fields,
              ...(description.trim() ? { description: description.trim() } : {}),
              ...(category ? { category_id: category } : {}),
              ...(imageKeys.length ? { image_keys: imageKeys } : {}),
              variants: sizeList.length
                ? sizeList.map((size) => ({ options: { size }, on_hand: onHand }))
                : [{ options: {}, on_hand: onHand }],
            },
          },
          t(`${title.trim()} ajouté au catalogue.`, `${title.trim()} added to the catalog.`),
        );
      }
      onClose();
    } catch (err) {
      if (!(err instanceof ApiError))
        flash(
          t('L’envoi d’une photo a échoué. Réessayez.', 'A photo failed to upload. Try again.'),
          'error',
        );
      setBusy(false);
    }
  }

  return (
    <Modal
      title={
        editing
          ? t('Modifier le produit', 'Edit the product')
          : t('Ajouter un produit', 'Add a product')
      }
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <p className="modal-copy">
          {editing
            ? t(
                'Les changements apparaissent dans votre boutique dès que vous enregistrez. Le stock se règle avec − et + sur la fiche.',
                'Changes show in your shop as soon as you save. Adjust stock with − and + on the card.',
              )
            : t(
                'Le produit apparaît dans votre boutique dès que vous l’ajoutez (dès qu’elle est publiée pour vos clients), et l’assistant peut le proposer.',
                'The product shows in your shop as soon as you add it (once the shop is published for customers), and the assistant can offer it.',
              )}
        </p>
        <div className="form-label">{t('Photos, jusqu’à 8', 'Photos, up to 8')}</div>
        <div className="photo-picks">
          {photos.map((p, i) => (
            <span className="photo-pick" key={p.url}>
              <img src={p.url} alt={`${t('Photo', 'Photo')} ${i + 1}`} />
              <button
                type="button"
                aria-label={t(`Retirer la photo ${i + 1}`, `Remove photo ${i + 1}`)}
                onClick={() => setPhotos((all) => all.filter((x) => x !== p))}
              >
                <X size={12} />
              </button>
              {i > 0 && (
                <button
                  type="button"
                  className="photo-first"
                  aria-label={t(
                    `Mettre la photo ${i + 1} en premier`,
                    `Make photo ${i + 1} the first`,
                  )}
                  onClick={() => setPhotos((all) => [p, ...all.filter((x) => x !== p)])}
                >
                  {t('En 1er', 'First')}
                </button>
              )}
            </span>
          ))}
          {photos.length < 8 && (
            <button
              type="button"
              className="photo-pick add"
              onClick={() => picker.current?.click()}
            >
              <Camera size={18} />
              <span>
                {photos.length ? t('Ajouter', 'Add') : t('Ajouter une photo', 'Add a photo')}
              </span>
            </button>
          )}
          <input
            ref={picker}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              const ok = files.filter(
                (f) => /^image\/(jpeg|png|webp)$/.test(f.type) && f.size <= 8 * 1024 * 1024,
              );
              if (ok.length < files.length)
                flash(
                  t(
                    'Certaines photos sont refusées : JPEG, PNG ou WebP, 8 Mo au plus.',
                    'Some photos were refused: JPEG, PNG or WebP, 8 MB at most.',
                  ),
                  'error',
                );
              setPhotos((all) =>
                [...all, ...ok.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(
                  0,
                  8,
                ),
              );
            }}
          />
        </div>
        <p className="form-hint">
          {t(
            'La première photo est celle que voient vos clients dans la boutique.',
            'The first photo is the one customers see in the shop.',
          )}
        </p>
        <label className="form-label" htmlFor="np-title">
          {t('Nom du produit', 'Product name')}
        </label>
        <input
          id="np-title"
          className="form-control"
          required
          minLength={2}
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('Ex. Robe en lin', 'E.g. Linen shirt dress')}
        />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div>
            <label className="form-label" htmlFor="np-price">
              {t('Prix', 'Price')} ({currency})
            </label>
            <input
              id="np-price"
              className="form-control"
              type="text"
              inputMode="decimal"
              required
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder={currencyExponent(currency) === 0 ? '1500' : '24.00'}
              aria-invalid={priceInvalid}
            />
          </div>
          {!editing && (
            <div>
              <label className="form-label" htmlFor="np-stock">
                {sizeList.length ? t('Stock par taille', 'Stock per size') : t('Stock', 'Stock')}
              </label>
              <input
                id="np-stock"
                className="form-control"
                type="number"
                inputMode="numeric"
                min="0"
                value={stock}
                onChange={(e) => setStock(e.target.value)}
              />
            </div>
          )}
        </div>
        {priceInvalid && (
          <p className="form-error">
            {t(
              `Entrez un montant en ${currency}, sans symbole (${currencyExponent(currency) === 0 ? 'sans décimale' : '2 décimales au plus'}).`,
              `Enter an amount in ${currency}, without a symbol (at most ${currencyExponent(currency)} decimals).`,
            )}
          </p>
        )}
        {!editing && (
          <>
            <label className="form-label" htmlFor="np-sizes">
              {t('Tailles ou pointures, facultatif', 'Sizes, optional')}
            </label>
            <input
              id="np-sizes"
              className="form-control"
              value={sizes}
              onChange={(e) => setSizes(e.target.value)}
              placeholder={t('Ex. 40, 41, 42 ou S, M, L', 'E.g. 40, 41, 42 or S, M, L')}
            />
          </>
        )}
        {categories.length > 0 && (
          <>
            <label className="form-label" htmlFor="np-cat">
              {t('Catégorie', 'Category')}
            </label>
            <select
              id="np-cat"
              className="form-control"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">{t('Sans catégorie', 'No category')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </>
        )}
        <label className="form-label" htmlFor="np-desc">
          {t('Description, facultatif', 'Description, optional')}
        </label>
        <textarea
          id="np-desc"
          className="form-control"
          maxLength={2000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t(
            'Matière, coupe, conseils d’entretien…',
            'Material, fit, care instructions…',
          )}
        />
        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose}>
            {t('Annuler', 'Cancel')}
          </button>
          <button
            className="button primary"
            type="submit"
            disabled={busy || !title.trim() || minor === null}
          >
            {editing ? (
              busy ? (
                t('Enregistrement…', 'Saving…')
              ) : (
                t('Enregistrer', 'Save')
              )
            ) : (
              <>
                <Plus size={14} /> {t('Ajouter au catalogue', 'Add to the catalog')}
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The shop's departments, next to the products they sort. Removing one leaves its products uncategorised. */
function Categories({
  list,
  onClose,
  onRemoved,
}: {
  list: Category[];
  onClose: () => void;
  onRemoved: (id: string) => void;
}) {
  const t = useT();
  const { mutate } = useDashboard();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const taken = list.some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
  async function add() {
    setBusy(true);
    try {
      await mutate(
        '/vendors/me/categories',
        { method: 'POST', body: { name: name.trim() } },
        t(`Catégorie ${name.trim()} ajoutée.`, `Category ${name.trim()} added.`),
      );
      setName('');
    } catch {
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t('Catégories', 'Categories')} onClose={onClose}>
      <p className="modal-copy">
        {t(
          'Les rayons de votre boutique, dans ses filtres. Supprimer une catégorie ne supprime aucun produit.',
          'The sections of your shop, shown in its filters. Deleting a category does not delete any product.',
        )}
      </p>
      <div className="zone-list">
        {list.map((c) => (
          <div
            className="zone-row"
            key={c.id}
            style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}
          >
            <span>{c.name}</span>
            <button
              type="button"
              className="button small ghost"
              aria-label={t(`Supprimer ${c.name}`, `Delete ${c.name}`)}
              onClick={() =>
                mutate(
                  `/vendors/me/categories/${c.id}`,
                  { method: 'DELETE' },
                  t(`Catégorie ${c.name} supprimée.`, `Category ${c.name} deleted.`),
                ).then(
                  () => onRemoved(c.id),
                  () => {},
                )
              }
            >
              <X size={12} />
            </button>
          </div>
        ))}
      </div>
      {list.length === 0 && (
        <p className="form-hint">{t('Aucune catégorie pour l’instant.', 'No categories yet.')}</p>
      )}
      <form
        className="zone-add"
        style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim().length >= 2 && !taken) add();
        }}
      >
        <div>
          <label className="form-label" htmlFor="c-name">
            {t('Nouvelle catégorie', 'New category')}
          </label>
          <input
            id="c-name"
            className="form-control"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('Ex. Robes', 'E.g. Dresses')}
            aria-invalid={taken}
          />
        </div>
        <button
          type="submit"
          className="button small"
          disabled={busy || name.trim().length < 2 || taken}
        >
          <Plus size={12} /> {t('Ajouter', 'Add')}
        </button>
      </form>
      {taken && (
        <p className="form-error">
          {t('Cette catégorie existe déjà.', 'This category already exists.')}
        </p>
      )}
    </Modal>
  );
}
