import { ServiceError } from '@/lib/integrations/service';
import { back, currentUserId, NONCE_COOKIE, originOf, redirectUriFor } from '@/lib/server/oauth-route';
import { integrationEnvStatus } from '@/lib/server/env';
import { integrationService } from '@/lib/server/integrations';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Starts "Connect Meta Ads": checks who is asking, then sends the browser to Meta. Opened by a normal link click (a GET navigation). */
export async function GET(req: Request) {
  const redirectUri = redirectUriFor(req), origin = originOf(redirectUri);
  const url = new URL(req.url);
  const projectId = url.searchParams.get('projectId') ?? '';
  const integrationId = url.searchParams.get('integrationId');
  const page = `/p/${encodeURIComponent(projectId)}/integrations`;
  try {
    const userId = await currentUserId();
    if (!userId) return back(origin, '/login');
    if (!/^[0-9a-f-]{36}$/i.test(projectId) || (integrationId && !/^[0-9a-f-]{36}$/i.test(integrationId))) return back(origin, '/projects');
    if (!integrationEnvStatus().ready) return back(origin, page, { meta_error: 'not_configured' });
    const { url: dest, nonce } = await integrationService().metaStart({ userId, projectId, integrationId, redirectUri });
    const res = back(origin, '/'); res.headers.set('location', dest);                      // Meta's own sign-in page
    res.cookies.set(NONCE_COOKIE, nonce, { httpOnly: true, secure: origin.startsWith('https'), sameSite: 'lax', path: '/api/integrations/meta', maxAge: 600 });
    return res;
  } catch (e) {
    if (!(e instanceof ServiceError)) console.error('[meta-start] unexpected error:', (e as Error).message);
    return back(origin, page, { meta_error: e instanceof ServiceError ? e.code : 'internal' });
  }
}
