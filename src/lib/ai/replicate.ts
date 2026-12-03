// Minimal Replicate client for ONE text model. Server only: the API key is passed in by the caller and is never logged or returned.
// All requests go to api.replicate.com. The model's real input field names are read from Replicate (cached), so a model whose fields differ
// from the usual (prompt, system_prompt, ...) still works, and an unusable model fails with a clear message instead of a vague 422.
export type AiErrorKind = 'not_configured' | 'auth' | 'billing' | 'not_found' | 'rejected' | 'rate_limited' | 'server' | 'network' | 'timeout' | 'empty' | 'invalid_response' | 'failed';
export class AiError extends Error {
  kind: AiErrorKind;
  constructor(kind: AiErrorKind, message: string) { super(message); this.name = 'AiError'; this.kind = kind; }
}
export interface AiConfig { token: string; model: string }
export interface RunInput { system: string; prompt: string; effort?: 'none' | 'low' | 'medium' | 'high'; verbosity?: 'low' | 'medium' | 'high'; maxTokens?: number }
export interface RunDeps { fetchFn?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number; waitMs?: number; pollEveryMs?: number }

const API = 'https://api.replicate.com/v1';
export const DEFAULT_MODEL = 'openai/gpt-5.6-luna';
export const MODEL_RE = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,63}$/i;
const FALLBACK_KEYS = ['prompt', 'system_prompt', 'reasoning_effort', 'verbosity', 'max_completion_tokens'];
const schemaCache = new Map<string, { keys: Set<string>; at: number }>();
export const _clearSchemaCache = () => schemaCache.clear();

const headers = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json', ...extra });
const safeText = (s: unknown, n = 200) => String(s ?? '').replace(/r8_[A-Za-z0-9]+/g, '[key]').replace(/\s+/g, ' ').slice(0, n);

function fail(status: number, body: string): never {
  let detail = ''; try { const j = JSON.parse(body) as { detail?: unknown; title?: unknown }; detail = safeText(j.detail ?? j.title); } catch { detail = safeText(body, 120); }
  if (status === 401 || status === 403) throw new AiError('auth', 'Replicate rejected the API key. Check the key saved on the server.');
  if (status === 402) throw new AiError('billing', 'Replicate says the account has no credit or billing is not set up. Add credit at replicate.com/account/billing.');
  if (status === 404) throw new AiError('not_found', 'Replicate could not find that model. Check the model name saved on the server.');
  if (status === 422) throw new AiError('rejected', `The model rejected the request${detail ? `: ${detail}` : ''}.`);
  if (status === 429) throw new AiError('rate_limited', 'Replicate is rate limiting requests. Try again in a minute.');
  if (status >= 500) throw new AiError('server', `Replicate had a temporary problem (${status}). Try again.`);
  throw new AiError('invalid_response', `Unexpected response from Replicate (${status})${detail ? `: ${detail}` : ''}.`);
}

/** The input fields the model accepts, from its published schema. Falls back to the usual OpenAI-on-Replicate fields if the schema cannot be read. */
export async function inputKeys(cfg: AiConfig, deps: RunDeps = {}): Promise<Set<string>> {
  const now = (deps.now ?? Date.now)();
  const hit = schemaCache.get(cfg.model);
  if (hit && now - hit.at < 3_600_000) return hit.keys;
  let keys = new Set(FALLBACK_KEYS);
  try {
    const res = await (deps.fetchFn ?? fetch)(`${API}/models/${cfg.model}`, { headers: headers(cfg.token) });
    if (res.status === 401 || res.status === 403) fail(res.status, await res.text());
    if (res.ok) {
      const j = await res.json() as { latest_version?: { openapi_schema?: { components?: { schemas?: { Input?: { properties?: Record<string, unknown> } } } } } };
      const props = j.latest_version?.openapi_schema?.components?.schemas?.Input?.properties;
      if (props && Object.keys(props).length) keys = new Set(Object.keys(props));
    }
  } catch (e) { if (e instanceof AiError) throw e; /* network trouble: use the usual fields; the prediction call reports real problems */ }
  schemaCache.set(cfg.model, { keys, at: now });
  return keys;
}

export function buildInput(keys: Set<string>, i: RunInput): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (keys.has('prompt')) {
    if (keys.has('system_prompt')) { input.system_prompt = i.system; input.prompt = i.prompt; }
    else input.prompt = `${i.system}\n\n${i.prompt}`;                                         // no system field: put the rules first in the prompt
  } else if (keys.has('messages')) {
    input.messages = [{ role: 'system', content: i.system }, { role: 'user', content: i.prompt }];
  } else throw new AiError('rejected', 'This model has no text prompt input, so it cannot be used for the advisor. Choose a text model.');
  if (keys.has('reasoning_effort') && i.effort) input.reasoning_effort = i.effort;
  if (keys.has('verbosity') && i.verbosity) input.verbosity = i.verbosity;
  if (i.maxTokens) { if (keys.has('max_completion_tokens')) input.max_completion_tokens = i.maxTokens; else if (keys.has('max_tokens')) input.max_tokens = i.maxTokens; }
  return input;
}

const textOf = (out: unknown): string => (Array.isArray(out) ? out.map((x) => (typeof x === 'string' ? x : '')).join('') : typeof out === 'string' ? out : '');

/** Runs the model and returns its text. Waits up to `waitMs` in total (default 52s, inside a 60s serverless function). */
export async function runModel(cfg: AiConfig, i: RunInput, deps: RunDeps = {}): Promise<string> {
  if (!cfg.token || !MODEL_RE.test(cfg.model)) throw new AiError('not_configured', 'AI is not set up on this server yet.');
  const f = deps.fetchFn ?? fetch, sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))), now = deps.now ?? Date.now;
  const started = now(), budget = deps.waitMs ?? 52_000;
  const keys = await inputKeys(cfg, deps);
  const input = buildInput(keys, i);
  let res: Response;
  try {
    res = await f(`${API}/models/${cfg.model}/predictions`, { method: 'POST', headers: headers(cfg.token, { prefer: 'wait=30', 'cancel-after': '2m' }), body: JSON.stringify({ input }) });
  } catch (e) { throw new AiError('network', `Could not reach Replicate: ${safeText((e as Error).message, 100)}`); }
  if (!res.ok) fail(res.status, await res.text());
  let p = await res.json() as { status?: string; output?: unknown; error?: unknown; urls?: { get?: string; cancel?: string } };
  const safeUrl = (u?: string) => (typeof u === 'string' && u.startsWith(`${API}/`) ? u : null);
  while (p.status === 'starting' || p.status === 'processing') {
    const get = safeUrl(p.urls?.get);
    if (!get) throw new AiError('invalid_response', 'Replicate did not return a way to check the result.');
    if (now() - started > budget) {
      const cancel = safeUrl(p.urls?.cancel); if (cancel) { try { await f(cancel, { method: 'POST', headers: headers(cfg.token) }); } catch { /* best effort */ } }
      throw new AiError('timeout', 'The model took too long to answer. Try again, or ask a narrower question.');
    }
    await sleep(deps.pollEveryMs ?? 1500);
    try { const r = await f(get, { headers: headers(cfg.token) }); if (!r.ok) fail(r.status, await r.text()); p = await r.json(); }
    catch (e) { if (e instanceof AiError) throw e; throw new AiError('network', 'Lost the connection to Replicate while waiting for the answer.'); }
  }
  if (p.status !== 'succeeded') throw new AiError('failed', `The model could not answer${p.error ? `: ${safeText(p.error)}` : '.'}`);
  const text = textOf(p.output).trim();
  if (!text) throw new AiError('empty', 'The model returned an empty answer. Try again.');
  return text;
}
