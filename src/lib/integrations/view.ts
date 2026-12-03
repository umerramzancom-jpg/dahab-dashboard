// Shapes and small helpers shared by the integration pages (safe for the browser).
import type { SyncStats } from './sync-engine.ts';

export interface IntegrationView {
  id: string; display_name: string; external_account_id: string; status: 'connected' | 'needs_attention' | 'disconnected'; config: unknown;
  sync_state: { phase?: string; unmapped?: string[] } | null; last_sync_at: string | null; last_sync_status: 'success' | 'partial' | 'error' | null;
  last_error: string | null; connected_at: string; disconnected_at: string | null; products: number; orders: number;
}
export interface RunView { id: string; integration_id: string; trigger: string; status: string; started_at: string; duration_ms: number | null; stats: Partial<SyncStats> | null; error: string | null }

/** Deterministic date/time in a given time zone (same text on server and browser, so no hydration mismatch). */
export function formatWhen(iso: string | null, tz: string): string {
  if (!iso) return 'never';
  try { return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(new Date(iso)); } catch { return iso; }
}
export const STATUS_TEXT: Record<IntegrationView['status'], string> = { connected: 'Connected', needs_attention: 'Needs attention', disconnected: 'Disconnected' };

/** One-line connection summary for a project card. */
export function integrationSummary(list: { status: string }[]): { label: string; tone: 'none' | 'ok' | 'warn' } {
  const live = list.filter((i) => i.status !== 'disconnected');
  if (live.length === 0) return { label: list.length ? 'Disconnected' : 'No integrations', tone: 'none' };
  if (live.some((i) => i.status === 'needs_attention')) return { label: 'Needs attention', tone: 'warn' };
  return { label: `${live.length} connected`, tone: 'ok' };
}
