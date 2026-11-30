'use client';

// Conversations (the agent's inbox, proxied by next.config.ts). Conversation modes follow architecture.md 4.4 and 6.6:
// the vendor writing in a thread takes over (human, 30 minutes without a message hands it back to the bot), and the
// thread's head takes over or gives back in one tap.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../lang';
import { ProposeCart, ShowProducts, ThreadCards } from '../chat-selling';
import { newKey, useDashboard, useResource } from '../data';
import { fmtAgo, fmtTime, fmtWhen, initials, MODE_LABEL } from '../format';
import {
  Bot,
  Headset,
  MessageCircle,
  Package,
  Plus,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
} from '../icons';
import type { ChatMessage, ConversationMode, ConversationSummary, Page } from '../types';
import { Empty, Failed, Loading, PageTitle } from '../ui';

export function Conversations({ id }: { id?: string }) {
  const t = useT();
  const router = useRouter();
  const chats = useResource<Page<ConversationSummary>>('/conversations', 15_000);
  const [search, setSearch] = useState('');

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (chats.data?.data ?? [])
      .filter(
        (c) => !q || `${c.customer_label} ${c.last_message.text ?? ''}`.toLowerCase().includes(q),
      )
      .sort((a, b) => {
        // The ones waiting for the vendor first, then the most recent.
        const w = Number(b.mode === 'human') - Number(a.mode === 'human');
        return w || b.last_message.created_at.localeCompare(a.last_message.created_at);
      });
  }, [chats.data, search]);
  const current = (chats.data?.data ?? []).find((c) => c.id === id);

  // On a wide screen, open the first conversation when none is chosen.
  useEffect(() => {
    if (!id && list[0] && window.matchMedia('(min-width: 701px)').matches)
      router.replace(`/app/conversations/${list[0].id}`);
  }, [id, list, router]);

  // On a phone the thread sits under the list: bring it up when a conversation opens.
  const pane = useRef<HTMLDivElement>(null);
  const opened = Boolean(current);
  useEffect(() => {
    if (id && opened && window.matchMedia('(max-width: 700px)').matches)
      pane.current?.scrollIntoView({ block: 'start' });
  }, [id, opened]);

  return (
    <>
      <PageTitle
        eyebrow={t('Ventes · conversations', 'Sales · conversations')}
        title={t('Discussions', 'Conversations')}
        description={t(
          'L’assistant répond aux clients de votre boutique. Reprenez la main quand vous le souhaitez : dès que vous écrivez, il se met en pause 30 minutes.',
          'The assistant answers your shop’s customers. Take over whenever you like: as soon as you write, it pauses for 30 minutes.',
        )}
      />
      {chats.error && !chats.data ? (
        <Failed error={chats.error} retry={chats.reload} />
      ) : !chats.data ? (
        <Loading />
      ) : (
        <div className="panel conversation-layout">
          <div className="conversation-list">
            <div className="conversation-search">
              <label className="search-wrap">
                <Search size={14} />
                <input
                  className="search"
                  aria-label={t('Chercher une discussion', 'Search conversations')}
                  placeholder={t('Chercher un client…', 'Search for a customer…')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            </div>
            {list.map((c) => (
              <Link
                key={c.id}
                href={`/app/conversations/${c.id}`}
                // The page keeps its place; on a phone the effect above brings the thread up.
                scroll={false}
                className={`conversation ${id === c.id ? 'active' : ''}`}
                aria-current={id === c.id ? 'page' : undefined}
              >
                <div className="avatar">{initials(c.customer_label)}</div>
                <div className="conversation-name">
                  <strong>{c.customer_label}</strong>
                  <p>
                    {c.mode === 'human' ? '✋ ' : ''}
                    {c.last_message.text ?? '…'}
                  </p>
                </div>
                <div className="conversation-meta">
                  {fmtAgo(c.last_message.created_at).replace(/^il y a |\sago$/, '')}
                  {(c.unread_count > 0 || c.mode === 'human') && <i className="unread-dot" />}
                </div>
              </Link>
            ))}
            {list.length === 0 && (
              <Empty
                icon={MessageCircle}
                title={t('Aucune discussion', 'No conversations')}
                text={t(
                  'Les conversations de votre boutique apparaîtront ici.',
                  'Your shop’s conversations will show up here.',
                )}
              />
            )}
          </div>
          <div className="chat-pane" ref={pane}>
            {current ? (
              <Thread key={current.id} chat={current} />
            ) : (
              <Empty
                icon={MessageCircle}
                title={t('Choisissez une discussion', 'Pick a conversation')}
                text={t(
                  'Sélectionnez un client pour voir ses messages.',
                  'Select a customer to see their messages.',
                )}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * On a phone, the selling tools fold into a « + » menu beside the reply box (the row of two buttons above it is hidden
 * there): it opens upwards, and closes on a choice, a tap elsewhere or Escape.
 */
function ComposeTools({ onPick }: { onPick: (tool: 'products' | 'order') => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const pick = (tool: 'products' | 'order') => {
    setOpen(false);
    onPick(tool);
  };
  return (
    <div className="compose-tools" ref={box}>
      <button
        type="button"
        className="icon-button"
        aria-label={t('Outils de vente', 'Selling tools')}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Plus size={16} />
      </button>
      {open && (
        <div className="compose-tools-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => pick('products')}>
            <Package size={15} /> {t('Montrer des produits', 'Show products')}
          </button>
          <button type="button" role="menuitem" onClick={() => pick('order')}>
            <ShoppingBag size={15} /> {t('Proposer un panier', 'Suggest a cart')}
          </button>
        </div>
      )}
    </div>
  );
}

function Thread({ chat }: { chat: ConversationSummary }) {
  const t = useT();
  const author: Record<ChatMessage['author'], string> = {
    customer: '',
    agent: t('Assistant Selly · ', 'Selly assistant · '),
    vendor: t('Vous · ', 'You · '),
    system: '',
  };
  const { mutate, demo, refresh } = useDashboard();
  // The thread's own stream (agent, GET /conversations/{id}/events) brings messages at once; polling stays as a
  // slow fallback for networks that drop it.
  const messages = useResource<Page<ChatMessage>>(`/conversations/${chat.id}/messages`, 20_000);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [typing, setTyping] = useState(false);
  const [selling, setSelling] = useState<'products' | 'order' | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const count = messages.data?.data.length ?? 0;
  const reload = messages.reload;

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [count, typing]);

  useEffect(() => {
    if (demo) return;
    const es = new EventSource(`/api/v1/conversations/${encodeURIComponent(chat.id)}/events`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    es.addEventListener('message', () => {
      setTyping(false);
      reload();
      refresh();
    });
    es.addEventListener('mode', () => refresh());
    es.addEventListener('typing', () => {
      setTyping(true);
      clearTimeout(timer);
      timer = setTimeout(() => setTyping(false), 8000);
    });
    return () => {
      clearTimeout(timer);
      es.close();
    };
  }, [chat.id, demo, refresh, reload]);

  const setMode = (mode: ConversationMode, done: string) =>
    mutate(`/conversations/${chat.id}/mode`, { method: 'POST', body: { mode } }, done).catch(
      () => {},
    );

  return (
    <>
      <div className="chat-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <div className="avatar">{initials(chat.customer_label)}</div>
          <div style={{ minWidth: 0 }}>
            <div className="chat-head-name">{chat.customer_label}</div>
            <div className="chat-head-sub">
              {chat.order_number ? `${t('Commande', 'Order')} ${chat.order_number} · ` : ''}
              {MODE_LABEL[chat.mode]}
              {chat.mode === 'human' && chat.human_until
                ? t(` jusqu’à ${fmtTime(chat.human_until)}`, ` until ${fmtTime(chat.human_until)}`)
                : ''}
            </div>
          </div>
        </div>
        {/* One action: take over, or give back. On a phone it is its icon alone (chat-head-action in the CSS). */}
        {chat.mode === 'bot' ? (
          <button
            type="button"
            className="button small chat-head-action"
            aria-label={t('Reprendre la main', 'Take over')}
            title={t('Reprendre la main', 'Take over')}
            onClick={() =>
              setMode(
                'human',
                t(
                  'Vous avez la main. L’assistant se tait dans cette discussion.',
                  'You have the conversation. The assistant stays silent here.',
                ),
              )
            }
          >
            <Headset size={13} />{' '}
            <span className="button-label">{t('Reprendre la main', 'Take over')}</span>
          </button>
        ) : (
          <button
            type="button"
            className="button small olive chat-head-action"
            aria-label={t('Rendre à l’assistant', 'Hand back to the assistant')}
            title={t('Rendre à l’assistant', 'Hand back to the assistant')}
            onClick={() =>
              setMode(
                'bot',
                t(
                  'L’assistant reprend cette discussion.',
                  'The assistant takes this conversation back.',
                ),
              )
            }
          >
            <Sparkles size={13} />{' '}
            <span className="button-label">{t('Rendre à l’assistant', 'Hand back')}</span>
          </button>
        )}
      </div>
      <div className="chat-thread" aria-live="polite">
        {messages.error && !messages.data ? (
          <Failed error={messages.error} retry={messages.reload} />
        ) : (
          (messages.data?.data ?? []).map((m) =>
            m.author === 'system' ? (
              <div key={m.id} className="bubble system">
                {m.text}
              </div>
            ) : (
              <div
                key={m.id}
                className={`bubble ${m.author === 'vendor' ? 'me' : m.author === 'agent' ? 'bot' : ''}`}
              >
                <div>
                  {m.text ??
                    (m.kind === 'audio'
                      ? t('🎤 Message vocal', '🎤 Voice message')
                      : m.kind === 'image'
                        ? '📷 Photo'
                        : '')}
                </div>
                <ThreadCards cards={m.cards} />
                <div className="bubble-time">
                  {m.author === 'agent' && (
                    <Bot size={10} style={{ verticalAlign: '-1px', marginRight: 4 }} />
                  )}
                  {author[m.author]}
                  {fmtWhen(m.created_at)}
                </div>
              </div>
            ),
          )
        )}
        {typing && (
          <div className="bubble bot" role="status">
            <span className="bubble-time" style={{ marginTop: 0 }}>
              {t('L’assistant écrit…', 'The assistant is typing…')}
            </span>
          </div>
        )}
        <div ref={end} />
      </div>
      {chat.mode === 'bot' && (
        <div className="draft-note" style={{ margin: '10px 16px 0' }}>
          {t(
            'L’assistant répond ici. Écrire un message vous donne la main pendant 30 minutes.',
            'The assistant replies here. Writing a message gives you the conversation for 30 minutes.',
          )}
        </div>
      )}
      <div className="sell-actions">
        <button type="button" className="button small" onClick={() => setSelling('products')}>
          <Package size={13} /> {t('Montrer des produits', 'Show products')}
        </button>
        <button type="button" className="button small" onClick={() => setSelling('order')}>
          <ShoppingBag size={13} /> {t('Proposer un panier', 'Suggest a cart')}
        </button>
      </div>
      {selling === 'products' && <ShowProducts chat={chat} onClose={() => setSelling(null)} />}
      {selling === 'order' && <ProposeCart chat={chat} onClose={() => setSelling(null)} />}
      <form
        className="chat-compose"
        onSubmit={async (e) => {
          e.preventDefault();
          const body = text.trim();
          if (!body) return;
          setSending(true);
          try {
            await mutate(`/conversations/${chat.id}/messages`, {
              method: 'POST',
              body: { text: body, client_message_id: newKey() },
            });
            setText('');
          } catch {
          } finally {
            setSending(false);
          }
        }}
      >
        <ComposeTools onPick={setSelling} />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('Écrire au client…', 'Write to the customer…')}
          aria-label={t('Votre réponse', 'Your reply')}
          maxLength={2000}
        />
        <button
          className="button primary small"
          type="submit"
          disabled={sending || !text.trim()}
          aria-label={t('Envoyer la réponse', 'Send the reply')}
        >
          <Send size={14} />
        </button>
      </form>
    </>
  );
}
