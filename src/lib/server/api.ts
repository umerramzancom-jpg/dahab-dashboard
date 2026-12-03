import 'server-only';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { ServiceError } from '@/lib/integrations/service';
import { integrationEnvStatus } from './env';

const MAX_BODY = 16 * 1024;
const NO_STORE = { 'cache-control': 'no-store' };
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/** Browser requests must come from our own pages. Cookies are SameSite=Lax already; this closes the remaining gaps (defence in depth). */
function sameOrigin(req: Request): boolean {
  if (req.headers.get('sec-fetch-site') === 'same-origin') return true;
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

/** Wraps an authenticated, same-origin JSON POST endpoint. Errors are converted to safe messages; request bodies are never logged. */
export async function handle(req: Request, fn: (ctx: { userId: string; body: Record<string, unknown> }) => Promise<unknown>): Promise<NextResponse> {
  try {
    if (!sameOrigin(req)) return json({ error: 'Cross-site requests are not allowed', code: 'forbidden' }, 403);
    const env = integrationEnvStatus();
    if (!env.ready) return json({ error: `Integrations are not configured on this server (missing: ${env.missing.join(', ')}).`, code: 'not_configured' }, 503);
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: 'Please log in again', code: 'unauthorized' }, 401);
    const text = await req.text();
    if (text.length > MAX_BODY) return json({ error: 'Request too large', code: 'too_large' }, 413);
    let body: Record<string, unknown> = {};
    if (text) { try { const p = JSON.parse(text); if (p && typeof p === 'object' && !Array.isArray(p)) body = p; else return json({ error: 'Invalid request', code: 'invalid_input' }, 400); } catch { return json({ error: 'Invalid request', code: 'invalid_input' }, 400); } }
    return json(await fn({ userId: user.id, body }));
  } catch (e) {
    if (e instanceof ServiceError) return json({ error: e.message, code: e.code }, e.status);
    console.error('[api] unexpected error:', (e as Error).message);
    return json({ error: 'Something went wrong. Please try again.', code: 'internal' }, 500);
  }
}
export const str = (v: unknown) => (typeof v === 'string' ? v : '');
