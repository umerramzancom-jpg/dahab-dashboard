// Local stand-in for Supabase's API gateway: signs JWTs and maps /rest/v1/* to PostgREST on :3333.
import crypto from 'node:crypto';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

export const SECRET = 'local-test-secret-local-test-secret-1234';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
export function signJwt(claims) {
  const head = b64({ alg: 'HS256', typ: 'JWT' }), body = b64({ aud: 'authenticated', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...claims });
  return `${head}.${body}.${crypto.createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
export const ANON_KEY = signJwt({ role: 'anon' });
export function verifyJwt(token) {
  const [h, b, sig] = String(token ?? '').split('.');
  if (!sig || crypto.createHmac('sha256', SECRET).update(`${h}.${b}`).digest('base64url') !== sig) return null;
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString());
  return claims.exp && claims.exp < Date.now() / 1000 ? null : claims;
}
const json = (rsp, code, body) => { rsp.writeHead(code, { 'content-type': 'application/json' }); rsp.end(JSON.stringify(body)); };
export function startProxy(target = 3333, port = 3334) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, rsp) => {
      // minimal stand-in for Supabase Auth (GoTrue) and Storage, so the real Next.js server can run against the local stack
      if (req.url.startsWith('/auth/v1/user')) {
        const claims = verifyJwt((req.headers.authorization ?? '').replace(/^Bearer /, ''));
        if (!claims?.sub || claims.role !== 'authenticated') return json(rsp, 401, { code: 401, msg: 'invalid JWT', error_code: 'bad_jwt' });
        return json(rsp, 200, { id: claims.sub, aud: 'authenticated', role: 'authenticated', email: claims.email ?? `${claims.sub}@test.invalid`, email_confirmed_at: '2026-01-01T00:00:00Z', phone: '', app_metadata: { provider: 'email' }, user_metadata: claims.user_metadata ?? {}, identities: [], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' });
      }
      if (req.url.startsWith('/storage/v1/')) {
        let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
          const paths = (() => { try { return JSON.parse(body).paths ?? []; } catch { return []; } })();
          json(rsp, 200, paths.length ? paths.map((p) => ({ error: null, path: p, signedURL: `/object/sign/project-logos/${p}?token=t` })) : { signedURL: '/object/sign/project-logos/x?token=t' });
        }); return;
      }
      const p = http.request({ host: '127.0.0.1', port: target, path: req.url.replace(/^\/rest\/v1/, '') || '/', method: req.method, headers: { ...req.headers, host: `127.0.0.1:${target}` } },
        (r) => { rsp.writeHead(r.statusCode, r.headers); r.pipe(rsp); });
      p.on('error', (e) => { rsp.writeHead(502); rsp.end(String(e)); });
      req.pipe(p);
    });
    srv.listen(port, () => resolve(srv));
  });
}
export const URL_ = 'http://127.0.0.1:3334';
export const SERVICE_KEY = signJwt({ role: 'service_role' });
const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
export const adminClient = () => createClient(URL_, SERVICE_KEY, opts);
export const anonClient = () => createClient(URL_, ANON_KEY, opts);
export const userJwt = (uid, extra = {}) => signJwt({ role: 'authenticated', sub: uid, ...extra });
export const userClient = (uid) => createClient(URL_, ANON_KEY, { ...opts, global: { headers: { Authorization: `Bearer ${userJwt(uid)}` } } });
export const sql = (q) => execFileSync('su', ['postgres', '-c', 'psql -q -t -A -d dahab_api'], { input: q, encoding: 'utf8' }).trim();
export const createUser = (id, email, name) => sql(`insert into auth.users(id,email,raw_user_meta_data) values ('${id}','${email}', jsonb_build_object('full_name','${name}'))`);
export const deleteUser = (id) => sql(`delete from auth.users where id='${id}'`);
