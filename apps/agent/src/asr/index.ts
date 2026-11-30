// Speech to text for customer voice notes (architecture.md sections 3.3, 7.5 and 8.2).
// The MVP ships the interface, providers behind it (an HTTP service, Whisper), a provider that declines
// (the agent then asks for a written message), and a scripted one for tests. Measure a provider on
// labelled voice notes of your customers' languages before switching it on (eval/asr-eval.ts).

export interface Transcript {
  text: string;
  /** 0 to 1. Below MIN_CONFIDENCE the agent asks for a written message. */
  confidence: number;
  /** ISO 639-1 code of the spoken language ("fr", "en", "es"...), or "mixed" / "unknown". */
  language: string;
}

export interface AsrProvider {
  readonly name: string;
  transcribe(audio: Buffer, contentType: string, signal?: AbortSignal): Promise<Transcript | null>;
}

export const MIN_ASR_CONFIDENCE = 0.6;

/** No speech-to-text configured: every voice note gets « could you write it? ». */
export class NoAsr implements AsrProvider {
  readonly name = 'none';
  async transcribe() {
    return null;
  }
}

/**
 * Any speech-to-text service behind a small HTTP contract, so the team can try any speech-to-text
 * service without changing the agent:
 *
 *   POST <ASR_URL>   body: the audio bytes   content-type: audio/webm | audio/ogg | audio/mp4
 *   200 { "text": "...", "confidence": 0.0-1.0, "language": "fr" | "en" | "es" | ... | "mixed" | "unknown" }
 *
 * `scripts/asr-eval.ts` measures a service on labelled voice notes before it is switched on.
 */
export class HttpAsr implements AsrProvider {
  readonly name = 'http';
  constructor(
    private readonly url: string,
    private readonly apiKey = '',
    private readonly timeoutMs = 8_000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async transcribe(
    audio: Buffer,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<Transcript | null> {
    const res = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: {
        'content-type': contentType,
        ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: new Uint8Array(audio),
      signal: signal ?? AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<Transcript>;
    if (typeof body.text !== 'string' || typeof body.confidence !== 'number') return null;

    return {
      text: body.text,
      confidence: Math.max(0, Math.min(1, body.confidence)),
      language: typeof body.language === 'string' && body.language ? body.language : 'unknown',
    };
  }
}

/**
 * Whisper behind an OpenAI-compatible `/audio/transcriptions` endpoint (Groq: whisper-large-v3).
 * Whisper covers the major languages; a note it is unsure about comes back with a low confidence and the
 * agent asks for a written message. Measure it with eval/asr-eval.ts before relying on it.
 */
export class WhisperAsr implements AsrProvider {
  readonly name: string;
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly model = 'whisper-large-v3',
    private readonly timeoutMs = 10_000,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly vocabulary = WHISPER_VOCABULARY,
  ) {
    this.name = `whisper:${model}`;
  }

  async transcribe(
    audio: Buffer,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<Transcript | null> {
    const ext = contentType.includes('ogg') ? 'ogg' : contentType.includes('mp4') ? 'm4a' : 'webm';
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(audio)], { type: contentType }), `voice.${ext}`);
    form.set('model', this.model);
    form.set('response_format', 'verbose_json');
    form.set('temperature', '0');
    // Vocabulary hint: shop words Whisper could mishear.
    form.set('prompt', this.vocabulary);
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}` },
      body: form,
      signal: signal ?? AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      text?: string;
      language?: string;
      segments?: { avg_logprob?: number; no_speech_prob?: number }[];
    };
    if (typeof body.text !== 'string') return null;
    return {
      text: body.text.trim(),
      confidence: whisperConfidence(body.segments ?? []),
      language: whisperLanguage(body.language),
    };
  }
}

export const WHISPER_VOCABULARY = 'order, delivery, pickup, size, color, price, discount, Stripe.';

/** Mean token probability over the segments, lowered by the chance that a segment is not speech. */
export function whisperConfidence(
  segments: { avg_logprob?: number; no_speech_prob?: number }[],
): number {
  if (segments.length === 0) return 0;
  const scores = segments.map(
    (s) => Math.exp(s.avg_logprob ?? -10) * (1 - (s.no_speech_prob ?? 0)),
  );
  return Math.max(0, Math.min(1, scores.reduce((a, b) => a + b, 0) / scores.length));
}

const WHISPER_LANGUAGES: Record<string, string> = {
  english: 'en',
  french: 'fr',
  spanish: 'es',
  portuguese: 'pt',
  german: 'de',
  italian: 'it',
  dutch: 'nl',
  arabic: 'ar',
  hindi: 'hi',
  chinese: 'zh',
  japanese: 'ja',
  korean: 'ko',
  turkish: 'tr',
  russian: 'ru',
  swahili: 'sw',
};

/** Whisper names languages in English (« french »); the agent uses ISO 639-1 codes. */
function whisperLanguage(language: string | undefined): Transcript['language'] {
  const l = (language ?? '').toLowerCase();
  if (/^[a-z]{2}$/.test(l)) return l;
  return WHISPER_LANGUAGES[l] ?? 'unknown';
}
/** ASR_URL (any service with the HttpAsr contract), or ASR_PROVIDER=groq-whisper with GROQ_API_KEY. */
export function asrFromEnv(env: NodeJS.ProcessEnv = process.env): AsrProvider {
  if (env.ASR_PROVIDER === 'groq-whisper') {
    if (!env.GROQ_API_KEY) throw new Error('ASR_PROVIDER=groq-whisper needs GROQ_API_KEY.');
    return new WhisperAsr(
      env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
      env.GROQ_API_KEY,
      env.ASR_MODEL || 'whisper-large-v3',
    );
  }
  return env.ASR_URL ? new HttpAsr(env.ASR_URL, env.ASR_API_KEY ?? '') : new NoAsr();
}

export class ScriptedAsr implements AsrProvider {
  readonly name = 'scripted';
  constructor(private readonly result: Transcript | null) {}
  async transcribe() {
    return this.result;
  }
}

/** Short-lived holder for uploaded voice notes, so the turn can transcribe the bytes. */
export class AudioUploads {
  private readonly items = new Map<
    string,
    {
      conversationId: string;
      contentType: string;
      maxBytes: number;
      bytes?: Buffer;
      coreKey?: string;
      at: number;
    }
  >();
  constructor(private readonly ttlMs = 60 * 60_000) {}

  reserve(key: string, conversationId: string, contentType: string, maxBytes: number) {
    this.sweep();
    this.items.set(key, { conversationId, contentType, maxBytes, at: Date.now() });
  }
  get(key: string) {
    const it = this.items.get(key);
    if (!it || Date.now() - it.at > this.ttlMs) return null;
    return it;
  }
  complete(key: string, bytes: Buffer, coreKey: string) {
    const it = this.items.get(key);
    if (it) Object.assign(it, { bytes, coreKey });
  }
  private sweep() {
    const t = Date.now();
    for (const [k, v] of this.items) if (t - v.at > this.ttlMs) this.items.delete(k);
  }
}
