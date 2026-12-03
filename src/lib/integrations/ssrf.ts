// Outbound requests to user-supplied store URLs. A store URL is attacker-controlled input, so the server must never be
// tricked into reaching internal services (cloud metadata, localhost, private networks). We block those at CONNECTION time
// (DNS rebinding safe: the address that is validated is the address that is connected to), refuse redirects, and cap time and size.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const v4 = (ip: string) => ip.split('.').map(Number);
function isPrivateV4(ip: string): boolean {
  const [a, b, c] = v4(ip);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) || (a === 192 && b === 0 && c === 2) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a >= 224;
}
function parseV6(ip: string): number[] | null {
  let s = ip.split('%')[0].toLowerCase();
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);                       // embedded IPv4 (::ffff:1.2.3.4)
  if (tail) { const [a, b, c, d] = v4(tail[1]); s = s.slice(0, -tail[1].length) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16); }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [], rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest].map((h) => parseInt(h, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}
/** True for loopback, private, link-local, CGNAT, documentation, multicast and reserved ranges (IPv4 and IPv6, incl. mapped/NAT64/6to4 forms). */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) return isPrivateV4(ip);
  if (!net.isIPv6(ip)) return true;                                       // not an IP at all: treat as unsafe
  const g = parseV6(ip);
  if (!g) return true;
  const embedded = (hi: number, lo: number) => isPrivateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)) return true;        // :: and ::1
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) return embedded(g[6], g[7]);   // ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) return embedded(g[6], g[7]);                                       // 64:ff9b::/96 NAT64
  if (g[0] === 0x2002) return embedded(g[1], g[2]);                                                         // 6to4
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00 || (g[0] === 0x2001 && g[1] === 0x0db8) || (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0);
}

export class UrlError extends Error { constructor(m: string) { super(m); this.name = 'UrlError'; } }
export class BlockedHostError extends Error { constructor(host: string) { super(`Requests to ${host} are not allowed (private or internal address)`); this.name = 'BlockedHostError'; } }
export class ResponseTooLargeError extends Error { constructor() { super('The store response was too large'); this.name = 'ResponseTooLargeError'; } }

export interface StoreUrl { origin: string; host: string; basePath: string; baseUrl: string }
/** Validates what a user typed as a store URL. HTTPS only, a real public-looking host name, no credentials, port 443 only. */
/** `allowHttp` is a TEST-ONLY switch (local mock stores). Production code never passes it. */
export function normalizeStoreUrl(input: string, opts: { allowHttp?: boolean } = {}): StoreUrl {
  let raw = String(input ?? '').trim();
  if (!raw) throw new UrlError('Enter your store URL, for example https://yourstore.com');
  if (raw.length > 300) throw new UrlError('That URL is too long');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try { u = new URL(raw); } catch { throw new UrlError('That does not look like a valid URL'); }
  if (u.protocol !== 'https:' && !(opts.allowHttp && u.protocol === 'http:')) throw new UrlError('The store URL must use HTTPS (https://…). WooCommerce API keys must never be sent over plain HTTP');
  if (u.username || u.password) throw new UrlError('Remove the username and password from the URL');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!opts.allowHttp && (net.isIP(host) || host.startsWith('['))) throw new UrlError('Use your store\'s domain name, not an IP address');
  if (!opts.allowHttp && (!host.includes('.') || /(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/.test(host))) throw new UrlError('That host name is not a public website');
  if (u.port && u.port !== '443' && !opts.allowHttp) throw new UrlError('Only the standard HTTPS port is supported');
  const basePath = u.pathname.replace(/\/+$/, '');
  if (basePath.length > 200 || !/^[A-Za-z0-9._~\-/]*$/.test(basePath)) throw new UrlError('The store URL path contains unsupported characters');
  const origin = `${u.protocol}//${u.host}`;
  return { origin, host: u.host.toLowerCase(), basePath, baseUrl: origin + basePath };
}

export interface RequestOptions { url: string; method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number; allowPrivate?: boolean }
export interface RequestResult { status: number; headers: Record<string, string>; body: string }
export type RequestFn = (o: RequestOptions) => Promise<RequestResult>;

/** The one function the server uses to call a store. Never follows redirects. `allowPrivate` exists for tests only and is never passed by production code. */
export const safeRequest: RequestFn = (o) => new Promise<RequestResult>((resolve, reject) => {
  let u: URL;
  try { u = new URL(o.url); } catch { return reject(new UrlError('Invalid URL')); }
  if (u.protocol !== 'https:' && !(o.allowPrivate && u.protocol === 'http:')) return reject(new UrlError('Only HTTPS is allowed'));
  const hostname = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(hostname) && isPrivateIp(hostname) && !o.allowPrivate) return reject(new BlockedHostError(hostname));
  const maxBytes = o.maxBytes ?? 5_000_000, timeoutMs = o.timeoutMs ?? 20_000;
  const lookup: net.LookupFunction = (host, options, cb) => {
    dns.lookup(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) return (cb as (e: Error) => void)(err);
      if (!o.allowPrivate) { const bad = addrs.find((a) => isPrivateIp(a.address)); if (bad) return (cb as (e: Error) => void)(new BlockedHostError(host)); }
      if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, addrs);
      return cb(null, addrs[0].address, addrs[0].family);
    });
  };
  const mod = u.protocol === 'https:' ? https : http;
  let done = false;
  const finish = (fn: () => void) => { if (!done) { done = true; clearTimeout(timer); fn(); } };
  const req = mod.request({ protocol: u.protocol, hostname, port: u.port || undefined, path: u.pathname + u.search, method: o.method ?? 'GET', lookup, agent: false,
    headers: { accept: 'application/json', 'accept-encoding': 'identity', 'user-agent': 'Andaza/1.0 (store sync)', ...(o.body !== undefined ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(o.body)) } : {}), ...(o.headers ?? {}) } }, (res) => {
    const chunks: Buffer[] = []; let size = 0;
    res.on('data', (c: Buffer) => { size += c.length; if (size > maxBytes) { res.destroy(); req.destroy(); return finish(() => reject(new ResponseTooLargeError())); } chunks.push(c); });
    res.on('end', () => finish(() => resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v ?? '')])), body: Buffer.concat(chunks).toString('utf8') })));
    res.on('error', (e) => finish(() => reject(e)));
  });
  const timer = setTimeout(() => { req.destroy(); finish(() => reject(new Error('The store took too long to respond'))); }, timeoutMs);
  req.on('error', (e) => finish(() => reject(e)));
  req.end(o.body);
});
