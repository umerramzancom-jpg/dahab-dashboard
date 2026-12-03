import { TRACKER_SOURCE } from '@/lib/tracking/script';
export const dynamic = 'force-static';
/** The tracking script. Public and cacheable: it holds no secrets and does nothing until the store's own page loads it with its site key. */
export function GET() {
  return new Response(TRACKER_SOURCE, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' } });
}
