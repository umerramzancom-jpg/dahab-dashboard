// Non-secret settings of a Meta Ads integration (integrations.config). Users can change only the two settings in metaSettingsSchema;
// the rest (account name, currency, token expiry) is written by the server and kept when settings are saved.
import { z } from 'zod';

export const metaSettingsSchema = z.object({
  days_back: z.number().int().min(7).max(365).default(90),            // how far back the first sync (and a Full resync) reads
  sync_interval_hours: z.number().int().min(1).max(168).default(24),
  // Only used when the ad account bills in a different currency than the project: 1 unit of the account currency = fx_rate units of the project currency.
  fx_rate: z.number().finite().min(0.000001).max(1_000_000).nullable().optional(),
});
export const metaConfigSchema = metaSettingsSchema.extend({
  ad_account_name: z.string().max(200).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  timezone_name: z.string().max(80).optional(),
  token_expires_at: z.string().max(40).nullable().optional(),         // ISO time; Meta tokens last about 60 days
});
export type MetaConfig = z.infer<typeof metaConfigSchema>;
export const DEFAULT_META_CONFIG: MetaConfig = metaConfigSchema.parse({});
/** Reads stored settings; anything invalid falls back to defaults rather than breaking a sync. */
export function resolveMetaConfig(raw: unknown): MetaConfig { const r = metaConfigSchema.safeParse(raw ?? {}); return r.success ? r.data : DEFAULT_META_CONFIG; }

/** Days of history re-read on every ordinary sync: Meta restates recent days (late conversions, attribution windows). */
export const RESTATE_DAYS = 28;

export const ACCOUNT_STATUS: Record<number, string> = { 1: 'Active', 2: 'Disabled', 3: 'Unsettled', 7: 'Pending review', 8: 'Pending settlement', 9: 'In grace period', 100: 'Pending closure', 101: 'Closed', 201: 'Any active', 202: 'Any closed' };
