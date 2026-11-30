import type { core } from '@selly/db';
import type { PgDatabase } from '@selly/db/orm';
import type { Config } from './config';
import type { EmailSender } from './modules/events/email';
import type { ObjectStore } from './modules/media/storage';
import type { PaymentProvider } from './modules/payments/provider';
import type { Signals } from './signals';

type Schema = { [K in keyof typeof core]: (typeof core)[K] };

/** Works for node-postgres (production) and PGlite (tests), and for transactions. */
export type Database = PgDatabase<any, Schema>;

export interface Context {
  config: Config;
  db: Database;
  now: () => Date;
  /** Stripe (or the fake that simulates it): Checkout Sessions, Connect accounts, webhook verification. */
  payments: PaymentProvider;
  /** Images and voice notes (S3-compatible storage, or memory in tests). */
  media: ObjectStore;
  /** Wake-ups for live streams (LISTEN/NOTIFY). */
  signals: Signals;
  log: Logger;
  /** Null when EMAIL_PROVIDER is none: no reset links, no codes, no email alerts. */
  email: EmailSender | null;
}

export interface Logger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export const silentLogger: Logger = { info: () => {}, warn: () => {}, error: () => {} };

declare module 'fastify' {
  interface FastifyInstance {
    ctx: Context;
  }
}
