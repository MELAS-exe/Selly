import { z } from 'zod';

/** ISO 4217 code, upper case. Which codes Selly sells in is decided by @selly/money. */
export const CurrencySchema = z.string().regex(/^[A-Z]{3}$/);
export const MoneySchema = z.object({
  amount: z.number().int().min(0),
  currency: CurrencySchema,
});
export type Money = z.infer<typeof MoneySchema>;

export const PlanIdSchema = z.enum(['starter', 'pro', 'business']);
export type PlanId = z.infer<typeof PlanIdSchema>;
