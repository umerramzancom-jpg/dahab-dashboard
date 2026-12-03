// Error type shared by every integration service (WooCommerce, Meta Ads). Kept in its own file so the services can import it without cycles.
export type ServiceCode = 'server_error' | 'invalid_url' | 'invalid_input' | 'invalid_settings' | 'not_found' | 'rate_limited' | 'currency_mismatch' | 'currency_unknown' | 'already_connected' | 'plan_limit' | 'not_disconnected' | 'wrong_store'
  | 'auth' | 'forbidden' | 'blocked' | 'network' | 'server' | 'invalid_response' | 'too_large' | 'rate_limited_store' | 'internal'
  | 'not_configured' | 'oauth_state' | 'oauth_denied' | 'session_expired' | 'wrong_provider' | 'wrong_account';
export class ServiceError extends Error {
  code: ServiceCode; status: number;
  constructor(code: ServiceCode, message: string, status = 400) { super(message); this.name = 'ServiceError'; this.code = code; this.status = status; }
}

/** Maps a database error from an integration write to a user-facing error (the plan limit is the only one the user can act on). */
export function planOrInternal(error: { code?: string; message?: string } | null) {
  if (error?.code === '53400') return new ServiceError('plan_limit', error.message ?? 'Integration limit reached for your plan', 403);
  return new ServiceError('internal', 'Could not save the integration', 500);
}
