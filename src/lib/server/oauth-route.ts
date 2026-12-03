import 'server-only';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export const NONCE_COOKIE = 'andaza_meta_oauth';
/** The public address of this deployment as the browser sees it (behind Vercel's proxy the Host header is the real one). META_REDIRECT_URI overrides it. */
export function redirectUriFor(req: Request): string {
  if (process.env.META_REDIRECT_URI) return process.env.META_REDIRECT_URI.trim();
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? new URL(req.url).host;
  const proto = req.headers.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return `${proto}://${host}/api/integrations/meta/callback`;
}
export const originOf = (redirectUri: string) => new URL(redirectUri).origin;
export async function currentUserId(): Promise<string | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user?.id ?? null;
}
export const back = (origin: string, path: string, params: Record<string, string> = {}) => {
  const u = new URL(path, origin);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = NextResponse.redirect(u, 303);
  res.headers.set('cache-control', 'no-store');
  return res;
};
