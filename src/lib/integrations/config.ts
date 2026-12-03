// Non-secret settings of a WooCommerce integration (stored in integrations.config). Validated on save and read leniently.
import { z } from 'zod';
import type { OrderStatus, PaymentStatus } from '../orders.ts';

const ORDER_STATUS = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled', 'returned', 'rto'] as const;
const PAYMENT = ['unpaid', 'collected', 'refunded', 'partially_refunded', 'auto'] as const;
export interface StatusRule { status: OrderStatus; payment: PaymentStatus | 'auto' }
/** How WooCommerce order statuses become Andaza statuses. Only delivered + collected counts as a sale. 'auto' = collected if the store recorded a payment date and it is not cash on delivery. */
export const DEFAULT_STATUS_MAP: Record<string, StatusRule> = {
  pending: { status: 'pending', payment: 'unpaid' }, 'on-hold': { status: 'pending', payment: 'unpaid' },
  processing: { status: 'confirmed', payment: 'auto' }, completed: { status: 'delivered', payment: 'collected' },
  cancelled: { status: 'cancelled', payment: 'unpaid' }, failed: { status: 'cancelled', payment: 'unpaid' }, refunded: { status: 'returned', payment: 'refunded' },
};
/** Statuses that are never imported (drafts and trash). */
export const SKIPPED_STATUSES = ['trash', 'auto-draft', 'draft', 'checkout-draft'];
export const FALLBACK_RULE: StatusRule = { status: 'confirmed', payment: 'unpaid' };

const money = z.number().finite().min(0).max(10_000_000);
export const wooConfigSchema = z.object({
  orders_since_days: z.number().int().min(1).max(3650).nullable().default(180),       // null = import all history
  status_map: z.record(z.string().regex(/^[a-z0-9_-]{1,40}$/, 'Invalid status name'), z.object({ status: z.enum(ORDER_STATUS), payment: z.enum(PAYMENT) })).default({}),
  default_costs: z.object({ delivery: money.optional(), cod_fee: money.optional(), rto: money.optional(), return_shipping: money.optional() }).default({}),
  sync_interval_hours: z.number().int().min(1).max(168).default(24),
});
export type WooConfig = z.infer<typeof wooConfigSchema>;
export const DEFAULT_WOO_CONFIG: WooConfig = wooConfigSchema.parse({});
/** Reads stored settings; anything invalid falls back to defaults rather than breaking a sync. */
export function resolveWooConfig(raw: unknown): WooConfig { const r = wooConfigSchema.safeParse(raw ?? {}); return r.success ? r.data : DEFAULT_WOO_CONFIG; }
export const effectiveStatusMap = (c: WooConfig): Record<string, StatusRule> => ({ ...DEFAULT_STATUS_MAP, ...c.status_map });
