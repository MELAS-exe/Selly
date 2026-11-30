// Conversation store operations shared by the chat, the inbox, the assistant and core events:
// the conversation mode machine of architecture.md section 4.4, and storing plus publishing messages.

import type {
  AgentReply,
  ChannelAdapter,
  ConversationRef,
  NormalisedMessage,
} from '../channels/types';
import type { EventHub } from '../chat/hub';
import type { Card, QuickReply } from '../core/types';
import { langOfLocale, pick } from '../i18n';
import type {
  AgentStore,
  Conversation,
  ConversationMode,
  ConversationState,
  NewMessage,
  StoredMessage,
} from '../store/types';

/** The ChatMessage of docs/api.json. */
export interface ChatMessageView {
  id: string;
  conversation_id: string;
  author: StoredMessage['author'];
  author_label: string | null;
  kind: StoredMessage['kind'];
  text: string | null;
  cards: Card[];
  quick_replies: QuickReply[];
  media_key: string | null;
  client_message_id: string | null;
  status: 'accepted' | 'processed' | 'failed';
  created_at: string;
}

/** The keys to set and to remove to go from one state to another. */
export function diffState(before: ConversationState, after: ConversationState) {
  const set: Record<string, unknown> = {};
  const unset: (keyof ConversationState)[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<
    keyof ConversationState
  >;
  for (const k of keys) {
    const a = after[k];
    if (a === undefined) {
      if (before[k] !== undefined) unset.push(k);
    } else if (JSON.stringify(a) !== JSON.stringify(before[k])) set[k] = a;
  }
  return { set: set as Partial<ConversationState>, unset };
}

export function toChatMessage(m: StoredMessage): ChatMessageView {
  return {
    id: m.id,
    conversation_id: m.conversationId,
    author: m.author,
    author_label: m.authorLabel,
    kind: m.kind,
    text: m.text,
    cards: m.cards,
    quick_replies: m.quickReplies,
    media_key: m.mediaKey,
    client_message_id: m.clientMessageId,
    status: m.status ?? 'processed',
    created_at: m.createdAt.toISOString(),
  };
}

/** Author labels the customer sees, in the shop's language (English unless the locale is French, Spanish or Portuguese). */
export const assistantLabel = (shopName: string, locale?: string) =>
  pick(langOfLocale(locale), {
    en: `${shopName}’s assistant`,
    fr: `Assistant de ${shopName}`,
    es: `Asistente de ${shopName}`,
    pt: `Assistente de ${shopName}`,
  });
export const vendorLabel = (shopName: string, locale?: string) =>
  pick(langOfLocale(locale), {
    en: `${shopName} (seller)`,
    fr: `${shopName} (vendeur)`,
    es: `${shopName} (vendedor)`,
    pt: `${shopName} (vendedor)`,
  });

export class ConversationService {
  constructor(
    private readonly store: AgentStore,
    private readonly hub: EventHub,
    private readonly humanMinutes: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * The mode in force now: `human` (or a timed `paused`) falls back to `bot` once `human_until` has passed.
   * Returns the conversation, updated and announced if the mode changed.
   */
  async refreshMode(conv: Conversation): Promise<Conversation> {
    if (conv.mode !== 'bot' && conv.humanUntil && conv.humanUntil <= this.now()) {
      return this.setMode(conv, 'bot', null, 'system');
    }
    return conv;
  }

  async setMode(
    conv: Conversation,
    mode: ConversationMode,
    humanUntil: Date | null,
    by: 'vendor' | 'agent' | 'system',
    label?: string,
  ): Promise<Conversation> {
    const updated = await this.store.updateConversation(conv.id, { mode, humanUntil });
    if (updated.mode !== conv.mode) {
      // The customer widget only distinguishes bot and human (docs/api.json, `mode` event).
      this.hub.publish(conv.id, 'mode', {
        mode: mode === 'bot' ? 'bot' : 'human',
        by,
        ...(label ? { label } : {}),
      });
    }
    return updated;
  }

  /** `human` for the given minutes (default 30, section 6.6). */
  humanUntilFromNow(minutes = this.humanMinutes) {
    return new Date(this.now().getTime() + minutes * 60_000);
  }

  async insertAndPublish(m: NewMessage): Promise<{ message: StoredMessage; created: boolean }> {
    const res = await this.store.insertMessage(m);
    if (res.created) this.hub.publish(m.conversationId, 'message', toChatMessage(res.message));
    return res;
  }

  /**
   * Stores and publishes the agent's reply. With `inReplyTo` (the last inbound message of the turn)
   * the reply has a deterministic client id, so a turn replayed after a crash never answers twice.
   */
  async agentReply(conv: Conversation, reply: AgentReply, label: string, inReplyTo?: string) {
    const hasOrder = reply.cards.some((c) => c.type === 'order');
    return (
      await this.insertAndPublish({
        conversationId: conv.id,
        direction: 'out',
        author: 'agent',
        authorLabel: label,
        kind: hasOrder ? 'order_link' : 'text',
        text: reply.text,
        cards: reply.cards,
        quickReplies: reply.quickReplies,
        clientMessageId: inReplyTo ? `reply:${inReplyTo}` : null,
        status: 'processed',
      })
    ).message;
  }

  async systemMessage(
    conv: Conversation,
    text: string,
    cards: Card[] = [],
    quickReplies: QuickReply[] = [],
  ) {
    return (
      await this.insertAndPublish({
        conversationId: conv.id,
        direction: 'out',
        author: 'system',
        kind: 'system',
        text,
        cards,
        quickReplies,
        status: 'processed',
      })
    ).message;
  }

  typing(conversationId: string, on: boolean) {
    this.hub.publish(conversationId, 'typing', { on });
  }
}

/** The web chat channel: the reply is stored and published on the conversation's SSE stream. */
export class WebChannelAdapter implements ChannelAdapter {
  readonly channel = 'web' as const;
  constructor(
    private readonly conversations: ConversationService,
    private readonly store: AgentStore,
    private readonly labelFor: (vendorId: string) => Promise<string>,
  ) {}

  async normalise(input: unknown): Promise<NormalisedMessage | null> {
    const b = input as {
      conversationId: string;
      client_message_id: string;
      kind: 'text' | 'audio';
      text?: string;
      media_key?: string;
      quick_reply_id?: string;
    };
    if (!b?.conversationId || !b.client_message_id) return null;
    return {
      channel: 'web',
      conversationId: b.conversationId,
      clientMessageId: b.client_message_id,
      role: 'customer',
      kind: b.kind,
      text: b.text,
      mediaKey: b.media_key,
      quickReplyId: b.quick_reply_id,
      receivedAt: new Date().toISOString(),
    };
  }

  async send(ref: ConversationRef, reply: AgentReply) {
    const conv = await this.store.getConversation(ref.conversationId);
    if (!conv) throw new Error(`conversation ${ref.conversationId} not found`);
    const msg = await this.conversations.agentReply(conv, reply, await this.labelFor(ref.vendorId));
    return { providerMessageId: msg.id };
  }
}
