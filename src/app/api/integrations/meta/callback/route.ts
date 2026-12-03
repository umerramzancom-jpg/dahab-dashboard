import { ServiceError } from '@/lib/integrations/service';
import { verifyState } from '@/lib/integrations/meta-oauth';
import { keyRing } from '@/lib/server/env';
import { back, currentUserId, NONCE_COOKIE, originOf, redirectUriFor } from '@/lib/server/oauth-route';
import { integrationService } from '@/lib/server/integrations';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const cookieOf = (req: Request, name: string) => (req.headers.get('cookie') ?? '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];

/** Meta sends the user back here. Never trusts the query string: the signed state, the browser cookie and the logged-in user must all agree. */
export async function GET(req: Request) {
  const redirectUri = redirectUriFor(req), origin = originOf(redirectUri);
  const q = new URL(req.url).searchParams;
  const state = q.get('state') ?? '';
  let page = '/projects';
  const done = (res: Response) => { (res as import('next/server').NextResponse).cookies.set(NONCE_COOKIE, '', { path: '/api/integrations/meta', maxAge: 0 }); return res; };
  try {
    const userId = await currentUserId();
    if (!userId) return back(origin, '/login');
    const st = verifyState(state, keyRing().current);
    if (st && st.u === userId) page = `/p/${st.p}/integrations`;
    if (q.get('error')) return done(back(origin, page, { meta_error: 'oauth_denied' }));                  // the user pressed Cancel at Meta (or Meta refused)
    const r = await integrationService().metaCallback({ userId, code: q.get('code') ?? '', state, nonce: cookieOf(req, NONCE_COOKIE), redirectUri });
    return done(back(origin, `/p/${r.projectId}/integrations`, { meta_session: r.sessionId }));
  } catch (e) {
    if (!(e instanceof ServiceError)) console.error('[meta-callback] unexpected error:', (e as Error).message);
    return done(back(origin, page, { meta_error: e instanceof ServiceError ? e.code : 'internal' }));
  }
}
