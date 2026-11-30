// Turn processing (architecture.md sections 7.2 and 8.2): one turn at a time per conversation,
// messages that arrive within the merge window go into the same turn, then entitlements, mode,
// voice notes, the engine, storage, the SSE publish, usage and the handoff.
//
// In memory: one agent instance in the MVP. With several instances this becomes a pg-boss job with a
// singleton key per conversation, behind the same `schedule` call.

import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { type AsrProvider, type AudioUploads, MIN_ASR_CONFIDENCE } from '../asr';
import type { AgentReply } from '../channels/types';
import type { CoreClient } from '../core/client';
import type { AgentProfile, NotificationRequest } from '../core/types';
import { type AgentEngine, handoffReply, type TurnResult, TurnTimeoutError } from '../engine';
import { formatAmount } from '../engine/money';
import { type Lang, langOfLocale, pick, replyLang } from '../i18n';
import {
  checkTurn,
  type EntitlementsCache,
  type ProfileCache,
  type RateLimiter,
  type UsageReporter,
} from '../quota';
import type { AgentStore, Conversation, StoredMessage } from '../store/types';
import type { HandoffRequest } from '../tools';
import { assistantLabel, type ConversationService, diffState } from '.';

export interface TurnDeps {
  store: AgentStore;
  core: CoreClient;
  engine: AgentEngine;
  conversations: ConversationService;
  entitlements: EntitlementsCache;
  usage: UsageReporter;
  profiles: ProfileCache;
  asr: AsrProvider;
  uploads: AudioUploads;
  /** 30 turns per hour per conversation (section 8.4). */
  turnLimiter: RateLimiter;
  mergeWindowMs: number;
  appBaseUrl: string;
  log: FastifyBaseLogger;
}

export interface TurnOutcome {
  reply: StoredMessage;
  result?: TurnResult;
}

const NOTIFY_EVERY_MS = 10 * 60_000;
const SUMMARY_EVERY_TURNS = 6;

/** Fixed texts, in the language of the person they go to (the vendor's locale, the customer's own words). */
const TEXT = {
  newMessage: {
    en: 'New customer message',
    fr: 'Nouveau message client',
    es: 'Nuevo mensaje de un cliente',
    pt: 'Nova mensagem de cliente',
  },
  voiceNote: { en: 'Voice note', fr: 'Message vocal', es: 'Nota de voz', pt: 'Nota de voz' },
  quotaTitle: {
    en: 'Reply quota reached',
    fr: 'Quota de réponses atteint',
    es: 'Cuota de respuestas alcanzada',
    pt: 'Cota de respostas atingida',
  },
  quotaBody: {
    en: 'The assistant no longer replies this month. Upgrade your plan or reply yourself.',
    fr: 'L’assistant ne répond plus ce mois-ci. Passez à l’offre supérieure ou répondez vous-même.',
    es: 'El asistente ya no responde este mes. Cambie a un plan superior o responda usted mismo.',
    pt: 'O assistente não responde mais este mês. Mude para um plano superior ou responda você mesmo.',
  },
  usageTitle: {
    en: '80 % of this month’s replies used',
    fr: '80 % des réponses du mois utilisées',
    es: '80 % de las respuestas del mes utilizadas',
    pt: '80 % das respostas do mês utilizadas',
  },
  handoffTitle: {
    en: 'A customer is waiting for your reply',
    fr: 'Un client attend votre réponse',
    es: 'Un cliente espera su respuesta',
    pt: 'Um cliente aguarda a sua resposta',
  },
  profileDown: {
    en: 'Shop profile unavailable.',
    fr: 'Profil boutique indisponible.',
    es: 'Perfil de la tienda no disponible.',
    pt: 'Perfil da loja indisponível.',
  },
  tooManyMessages: {
    en: 'More than 30 messages in one hour.',
    fr: 'Plus de 30 messages en une heure.',
    es: 'Más de 30 mensajes en una hora.',
    pt: 'Mais de 30 mensagens em uma hora.',
  },
  nothingToUndo: {
    en: 'There is nothing to undo.',
    fr: 'Il n’y a rien à annuler.',
    es: 'No hay nada que deshacer.',
    pt: 'Não há nada para desfazer.',
  },
  undoExpired: {
    en: 'The 5-minute window to undo has passed. Tell me the value to put back.',
    fr: 'Le délai de 5 minutes pour annuler est passé. Dites-moi la valeur à remettre.',
    es: 'Ya pasó el plazo de 5 minutos para deshacer. Dígame el valor que debo restaurar.',
    pt: 'O prazo de 5 minutos para desfazer passou. Diga-me o valor a restaurar.',
  },
  undoFailed: {
    en: 'I could not undo it. Try again, or tell me the value to put back.',
    fr: 'Je n’ai pas pu annuler. Réessayez, ou dites-moi la valeur à remettre.',
    es: 'No pude deshacerlo. Inténtelo de nuevo o dígame el valor que debo restaurar.',
    pt: 'Não consegui desfazer. Tente de novo ou diga-me o valor a restaurar.',
  },
  writeInstead: {
    en: 'Please write your message instead.',
    fr: 'Écrivez-moi votre message, s’il vous plaît.',
    es: 'Por favor, escríbame su mensaje.',
    pt: 'Por favor, escreva a sua mensagem.',
  },
  voiceUnclear: {
    en: 'I did not catch the voice note well. Could you write it?',
    fr: 'Je n’ai pas bien compris le vocal, pouvez-vous l’écrire ?',
    es: 'No entendí bien la nota de voz, ¿puede escribirla?',
    pt: 'Não entendi bem a nota de voz, pode escrevê-la?',
  },
  vendorFailed: {
    en: 'I could not process your request. Try again in a moment.',
    fr: 'Je n’ai pas pu traiter votre demande. Réessayez dans un instant.',
    es: 'No pude procesar su solicitud. Inténtelo de nuevo en un momento.',
    pt: 'Não consegui processar o seu pedido. Tente novamente daqui a pouco.',
  },
  timeout: {
    en: 'The assistant took too long to answer.',
    fr: 'L’assistant a mis trop de temps à répondre.',
    es: 'El asistente tardó demasiado en responder.',
    pt: 'O assistente demorou demais a responder.',
  },
  techError: {
    en: 'Technical error in the assistant.',
    fr: 'Erreur technique de l’assistant.',
    es: 'Error técnico del asistente.',
    pt: 'Erro técnico do assistente.',
  },
  unavailable: {
    en: 'Assistant unavailable',
    fr: 'Assistant indisponible',
    es: 'Asistente no disponible',
    pt: 'Assistente indisponível',
  },
};
const textOf = (lang: Lang, key: keyof typeof TEXT) => pick(lang, TEXT[key]);
/** What the customer wrote in this batch, to pick the language of the fixed reply. */
const wrote = (msgs: StoredMessage[]) => msgs.map((m) => m.text ?? '').join(' ');
export class TurnService {
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly lastNotified = new Map<string, number>();
  private readonly background = new Set<Promise<unknown>>();

  constructor(private readonly d: TurnDeps) {}

  /** Called after a customer message is stored: a turn runs once the merge window is quiet. */
  schedule(conversationId: string) {
    const existing = this.timers.get(conversationId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(conversationId);
      void this.runNow(conversationId).catch((err) =>
        this.d.log.error({ err, conversationId }, 'turn failed'),
      );
    }, this.d.mergeWindowMs);
    this.timers.set(conversationId, timer);
  }

  /** Runs a turn now, after any turn already running for this conversation. */
  runNow(conversationId: string): Promise<TurnOutcome | null> {
    const prev = this.chains.get(conversationId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.processOnce(conversationId));
    this.chains.set(conversationId, next);
    void next
      .finally(() => {
        if (this.chains.get(conversationId) === next) this.chains.delete(conversationId);
      })
      .catch(() => undefined);
    return next;
  }

  /** Resolves when no turn is scheduled or running (tests, graceful shutdown). */
  async idle(): Promise<void> {
    for (let i = 0; i < 1000; i++) {
      if (this.timers.size === 0 && this.chains.size === 0 && this.background.size === 0) return;
      await Promise.allSettled([...this.chains.values(), ...this.background]);
      if (this.timers.size > 0) await new Promise((r) => setTimeout(r, this.d.mergeWindowMs + 5));
    }
  }

  /** Background work (summaries, draft extraction) that idle() and shutdown wait for. */
  track(p: Promise<unknown>) {
    this.background.add(p);
    void p.finally(() => this.background.delete(p));
  }

  /** "Pause all chats" is stored, so it survives a restart and holds for every agent instance. */
  async isVendorPaused(vendorId: string): Promise<boolean> {
    const pause = await this.d.store.getVendorPause(vendorId);
    if (!pause) return false;
    if (pause.until && pause.until <= new Date()) {
      await this.d.store.setVendorPause(vendorId, false, null);
      return false;
    }
    return true;
  }

  /** set_bot_mode (vendor assistant) and the inbox "pause all" switch. */
  async setVendorBotMode(vendorId: string, mode: 'bot' | 'paused', minutes?: number) {
    if (mode === 'paused') {
      await this.d.store.setVendorPause(
        vendorId,
        true,
        minutes ? new Date(Date.now() + minutes * 60_000) : null,
      );
      return;
    }
    await this.d.store.setVendorPause(vendorId, false, null);
    // Chats that waited while the bot was paused get their answer now (section 4.4).
    const { rows } = await this.d.store.listInbox({ vendorId, mode: 'bot', limit: 100 });
    for (const r of rows) {
      if (r.lastMessage?.direction === 'in' && r.lastMessage.status === 'accepted')
        this.schedule(r.conversation.id);
    }
  }

  /** One turn, under the conversation lock: no two instances answer the same chat at once. */
  private processOnce(conversationId: string): Promise<TurnOutcome | null> {
    return this.d.store.withConversationLock(conversationId, () =>
      this.processLocked(conversationId),
    );
  }

  private async processLocked(conversationId: string): Promise<TurnOutcome | null> {
    let conv = await this.d.store.getConversation(conversationId);
    if (!conv) return null;
    conv = await this.d.conversations.refreshMode(conv);
    const pending = await this.d.store.pendingInbound(conv.id);
    if (pending.length === 0) return null;

    if (
      conv.role === 'customer' &&
      (conv.mode !== 'bot' || (await this.isVendorPaused(conv.vendorId)))
    ) {
      // The vendor is answering: the message is only stored, and the vendor is alerted (section 7.2).
      const vendorLang = await this.vendorLang(conv.vendorId);
      await this.notify(conv, {
        type: 'conversation.new',
        title: textOf(vendorLang, 'newMessage'),
        body: pending.at(-1)?.text?.slice(0, 120) ?? textOf(vendorLang, 'voiceNote'),
      });
      return null;
    }

    let profile: AgentProfile;
    try {
      profile = await this.d.profiles.get(conv.vendorId);
    } catch (err) {
      this.d.log.error({ err, vendorId: conv.vendorId }, 'agent profile unavailable');
      return this.fixedHandoff(conv, pending, 'Assistant', {
        reason: 'other',
        summary: textOf('en', 'profileDown'),
      });
    }
    const label = assistantLabel(profile.display_name, profile.locale);
    const vendorLang = langOfLocale(profile.locale);
    const customerLang = replyLang(wrote(pending), profile.locale);

    if (conv.role === 'customer') {
      if (!this.d.turnLimiter.take(conv.id).allowed) {
        return this.fixedHandoff(
          conv,
          pending,
          label,
          { reason: 'other', summary: textOf(vendorLang, 'tooManyMessages') },
          profile.locale,
        );
      }
      const check = checkTurn(await this.d.entitlements.get(conv.vendorId));
      if (!check.ok) {
        if (check.reason === 'quota_exceeded') {
          await this.notify(conv, {
            type: 'usage.warning',
            title: textOf(vendorLang, 'quotaTitle'),
            body: textOf(vendorLang, 'quotaBody'),
          });
        }
        return this.fixedHandoff(
          conv,
          pending,
          label,
          { reason: 'other', summary: `${textOf(vendorLang, 'unavailable')} (${check.reason}).` },
          profile.locale,
        );
      }
      // Voice notes need a plan with the feature and a usable transcript.
      const voice = await this.transcribe(
        pending,
        check.entitlements.features.voice_notes,
        customerLang,
      );
      if (voice.ask) {
        const reply = await this.d.conversations.agentReply(
          conv,
          { text: voice.ask, cards: [], quickReplies: [] },
          label,
          pending.at(-1)?.id,
        );
        await this.d.store.setMessageStatus(
          pending.map((m) => m.id),
          'processed',
        );
        return { reply };
      }
      return this.runEngine(conv, profile, pending, label, voice.transcripts);
    }

    // « Undo » after a risky change is undone by code, never by the model (section 8.4).
    const undoTap = pending.find((m) => m.quickReplyId?.startsWith('undo:'));
    if (undoTap)
      return this.undo(conv, pending, label, undoTap.quickReplyId?.slice(5) ?? '', profile);
    return this.runEngine(conv, profile, pending, label, {});
  }

  private async undo(
    conv: Conversation,
    pending: StoredMessage[],
    label: string,
    id: string,
    profile: AgentProfile,
  ): Promise<TurnOutcome> {
    const u = conv.state.undo;
    const lang = replyLang(wrote(pending), profile.locale);
    let text: string;
    if (!u || u.id !== id) {
      text = textOf(lang, 'nothingToUndo');
    } else if (new Date(u.expiresAt).getTime() < Date.now()) {
      text = textOf(lang, 'undoExpired');
    } else {
      try {
        if (u.kind === 'price') {
          await this.d.core.updateProduct(
            conv.vendorId,
            u.productId,
            { price: u.previous },
            { actor: `vendor:${conv.vendorId}` },
          );
          const price = formatAmount(u.previous, profile.locale);
          text = pick(lang, {
            en: `Undone: ${u.title} is back to ${price}.`,
            fr: `Annulé : ${u.title} revient à ${price}.`,
            es: `Deshecho: ${u.title} vuelve a ${price}.`,
            pt: `Desfeito: ${u.title} volta a ${price}.`,
          });
        } else {
          await this.d.core.adjustStock(
            conv.vendorId,
            u.variantId,
            { set_to: u.previousOnHand, reason: 'adjustment' },
            `undo-${u.id}`,
            { actor: `vendor:${conv.vendorId}` },
          );
          text = pick(lang, {
            en: `Undone: ${u.title} is back to ${u.previousOnHand} in stock.`,
            fr: `Annulé : ${u.title} revient à ${u.previousOnHand} en stock.`,
            es: `Deshecho: ${u.title} vuelve a ${u.previousOnHand} en stock.`,
            pt: `Desfeito: ${u.title} volta a ${u.previousOnHand} em estoque.`,
          });
        }
        await this.d.store.patchState(conv.id, {}, ['undo']);
      } catch (err) {
        this.d.log.warn({ err, conversationId: conv.id }, 'undo failed');
        text = textOf(lang, 'undoFailed');
      }
    }
    const reply = await this.d.conversations.agentReply(
      conv,
      { text, cards: [], quickReplies: [] },
      label,
      pending.at(-1)?.id,
    );
    await this.d.store.setMessageStatus(
      pending.map((m) => m.id),
      'processed',
    );
    return { reply };
  }

  private async transcribe(
    pending: StoredMessage[],
    allowed: boolean,
    lang: Lang,
  ): Promise<{ transcripts: Record<string, string>; ask?: string }> {
    const transcripts: Record<string, string> = {};
    const audio = pending.filter((m) => m.kind === 'audio');
    if (audio.length === 0) return { transcripts };
    if (!allowed) return { transcripts, ask: textOf(lang, 'writeInstead') };
    let understood = 0;
    for (const m of audio) {
      const up = m.mediaKey ? this.d.uploads.get(m.mediaKey) : null;
      const t = up?.bytes
        ? await this.d.asr.transcribe(up.bytes, up.contentType).catch(() => null)
        : null;
      if (t && t.confidence >= MIN_ASR_CONFIDENCE && t.text.trim()) {
        transcripts[m.id] = t.text.trim();
        understood++;
      }
    }
    const hasText = pending.some((m) => m.kind !== 'audio' && m.text);
    if (understood === 0 && !hasText) return { transcripts, ask: textOf(lang, 'voiceUnclear') };
    return { transcripts };
  }

  private async runEngine(
    conv: Conversation,
    profile: AgentProfile,
    pending: StoredMessage[],
    label: string,
    transcripts: Record<string, string>,
  ): Promise<TurnOutcome> {
    // Quick-reply taps without text become the button's label (section 8.2 step 3).
    const recent = await this.d.store.recentMessages(conv.id, 12);
    for (const m of pending) {
      if (!m.text && m.quickReplyId && !transcripts[m.id]) {
        const qr = recent.flatMap((x) => x.quickReplies).find((q) => q.id === m.quickReplyId);
        if (qr) transcripts[m.id] = qr.label;
      }
    }

    this.d.conversations.typing(conv.id, true);
    let result: TurnResult;
    try {
      result = await this.d.engine.runTurn({
        conversation: conv,
        profile,
        inbound: pending,
        transcripts,
        requestId: randomUUID().replaceAll('-', ''),
        setBotMode: async (scope, mode, minutes) => {
          if (scope === 'all') await this.setVendorBotMode(conv.vendorId, mode, minutes);
        },
        reportDraftUsage: async (reference) => {
          await this.d.usage.report(conv.vendorId, { metric: 'drafts', quantity: 1, reference });
        },
      });
    } catch (err) {
      this.d.conversations.typing(conv.id, false);
      const timeout = err instanceof TurnTimeoutError;
      this.d.log.error(
        { err, conversationId: conv.id },
        timeout ? 'turn deadline exceeded' : 'turn failed',
      );
      if (conv.role === 'vendor') {
        const reply = await this.d.conversations.agentReply(
          conv,
          {
            text: textOf(langOfLocale(profile.locale), 'vendorFailed'),
            cards: [],
            quickReplies: [],
          },
          label,
          pending.at(-1)?.id,
        );
        await this.d.store.setMessageStatus(
          pending.map((m) => m.id),
          'failed',
        );
        return { reply };
      }
      return this.fixedHandoff(
        conv,
        pending,
        label,
        {
          reason: 'other',
          summary: textOf(langOfLocale(profile.locale), timeout ? 'timeout' : 'techError'),
        },
        profile.locale,
      );
    }
    this.d.conversations.typing(conv.id, false);

    const last = pending.at(-1) as StoredMessage;
    const { set, unset } = diffState(conv.state, result.state);
    await this.d.store.patchState(conv.id, set, unset);
    conv = await this.d.store.updateConversation(conv.id, { lastInboundAt: last.createdAt });
    const reply = await this.d.conversations.agentReply(conv, result.reply, label, last.id);
    await this.d.store.setMessageStatus(
      pending.map((m) => m.id),
      'processed',
    );

    if (result.handoff && conv.role === 'customer')
      await this.handoff(conv, result.handoff, profile.locale);

    if (conv.role === 'customer') {
      const usage = await this.d.usage.report(conv.vendorId, {
        metric: 'agent_turns',
        quantity: 1,
        reference: last.id,
      });
      if (usage?.warning && !usage.exceeded && usage.used === Math.ceil(usage.limit * 0.8)) {
        await this.notify(conv, {
          type: 'usage.warning',
          title: textOf(langOfLocale(profile.locale), 'usageTitle'),
          body: pick(langOfLocale(profile.locale), {
            en: `${usage.used} of ${usage.limit} assistant replies.`,
            fr: `${usage.used} sur ${usage.limit} réponses de l’assistant.`,
            es: `${usage.used} de ${usage.limit} respuestas del asistente.`,
            pt: `${usage.used} de ${usage.limit} respostas do assistente.`,
          }),
        });
      }
    }

    if ((result.state.turnsSinceSummary ?? 0) >= SUMMARY_EVERY_TURNS) {
      this.track(
        this.d.engine.summarise(conv).then(async (summary) => {
          if (summary) await this.d.store.updateConversation(conv.id, { summary });
          await this.d.store.patchState(conv.id, { turnsSinceSummary: 0 }, []);
        }),
      );
    }
    return { reply, result };
  }

  private async fixedHandoff(
    conv: Conversation,
    pending: StoredMessage[],
    label: string,
    handoff: HandoffRequest,
    shopLocale?: string,
  ): Promise<TurnOutcome> {
    const lang = replyLang(wrote(pending), shopLocale);
    const fixed: AgentReply = { text: handoffReply(lang), cards: [], quickReplies: [] };
    const reply = await this.d.conversations.agentReply(conv, fixed, label, pending.at(-1)?.id);
    await this.d.store.setMessageStatus(
      pending.map((m) => m.id),
      'processed',
    );
    if (conv.role === 'customer') await this.handoff(conv, handoff, shopLocale);
    return { reply };
  }

  /** The language of the vendor's notifications: their shop locale, English when the profile is down. */
  private async vendorLang(vendorId: string): Promise<Lang> {
    const profile = await this.d.profiles.get(vendorId).catch(() => null);
    return langOfLocale(profile?.locale);
  }

  private async handoff(conv: Conversation, h: HandoffRequest, shopLocale?: string) {
    await this.d.conversations.setMode(
      conv,
      'human',
      this.d.conversations.humanUntilFromNow(),
      'agent',
    );
    await this.notify(
      conv,
      {
        type: 'conversation.handoff',
        title: textOf(langOfLocale(shopLocale), 'handoffTitle'),
        body: h.summary.slice(0, 200),
      },
      true,
    );
  }

  private async notify(
    conv: Conversation,
    n: Omit<NotificationRequest, 'conversation_id' | 'url'>,
    force = false,
  ) {
    const key = `${conv.id}:${n.type}`;
    const t = Date.now();
    if (!force && t - (this.lastNotified.get(key) ?? 0) < NOTIFY_EVERY_MS) return;
    this.lastNotified.set(key, t);
    try {
      await this.d.core.notifyVendor(conv.vendorId, {
        ...n,
        conversation_id: conv.id,
        // A dashboard path (core accepts /app/... only): the dashboard opens it on its own domain.
        url: `/app/conversations/${conv.id}`,
      });
    } catch (err) {
      this.d.log.warn({ err, conversationId: conv.id }, 'vendor notification failed');
    }
  }
}
