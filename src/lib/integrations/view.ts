// Shapes and small helpers shared by the integration pages (safe for the browser).
import type { SyncStats } from './sync-engine.ts';

export interface IntegrationView {
  id: string; provider: 'woocommerce' | 'meta_ads'; display_name: string; external_account_id: string; status: 'connected' | 'needs_attention' | 'disconnected'; config: unknown;
  sync_state: { phase?: string; unmapped?: string[] } | null; last_sync_at: string | null; last_sync_status: 'success' | 'partial' | 'error' | null;
  last_error: string | null; connected_at: string; disconnected_at: string | null; products: number; orders: number;
  campaigns: number; metricDays: number;       // Meta Ads: imported campaigns and daily rows
}
export interface RunView { id: string; integration_id: string; trigger: string; status: string; started_at: string; duration_ms: number | null; stats: Partial<SyncStats> | null; error: string | null }

/** Deterministic date/time in a given time zone (same text on server and browser, so no hydration mismatch). */
export function formatWhen(iso: string | null, tz: string): string {
  if (!iso) return 'never';
  try { return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(new Date(iso)); } catch { return iso; }
}
export const PROVIDER_TEXT: Record<IntegrationView['provider'], string> = { woocommerce: 'WooCommerce', meta_ads: 'Meta Ads' };
/** Meta sign-ins last about 60 days. 'expired' needs a new sign-in, 'soon' deserves a warning. */
export function tokenState(expiresAt: string | null | undefined, now = Date.now()): { state: 'ok' | 'soon' | 'expired' | 'unknown'; days: number | null } {
  if (!expiresAt) return { state: 'unknown', days: null };
  const t = new Date(expiresAt).getTime();
  if (!Number.isFinite(t)) return { state: 'unknown', days: null };
  const days = Math.floor((t - now) / 86_400_000);
  return { state: t <= now ? 'expired' : days < 7 ? 'soon' : 'ok', days };
}
export const STATUS_TEXT: Record<IntegrationView['status'], string> = { connected: 'Connected', needs_attention: 'Needs attention', disconnected: 'Disconnected' };

/** One-line connection summary for a project card. */
export function integrationSummary(list: { status: string }[]): { label: string; tone: 'none' | 'ok' | 'warn' } {
  const live = list.filter((i) => i.status !== 'disconnected');
  if (live.length === 0) return { label: list.length ? 'Disconnected' : 'No integrations', tone: 'none' };
  if (live.some((i) => i.status === 'needs_attention')) return { label: 'Needs attention', tone: 'warn' };
  return { label: `${live.length} connected`, tone: 'ok' };
}
