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
export function startProxy(target = 3333, port = 3334) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, rsp) => {
      const p = http.request({ host: '127.0.0.1', port: target, path: req.url.replace(/^\/rest\/v1/, '') || '/', method: req.method, headers: { ...req.headers, host: `127.0.0.1:${target}` } },
        (r) => { rsp.writeHead(r.statusCode, r.headers); r.pipe(rsp); });
      p.on('error', (e) => { rsp.writeHead(502); rsp.end(String(e)); });
      req.pipe(p);
    });
    srv.listen(port, () => resolve(srv));
  });
}
export const URL_ = 'http://127.0.0.1:3334';
const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
export const anonClient = () => createClient(URL_, ANON_KEY, opts);
export const userClient = (uid) => createClient(URL_, ANON_KEY, { ...opts, global: { headers: { Authorization: `Bearer ${signJwt({ role: 'authenticated', sub: uid })}` } } });
export const sql = (q) => execFileSync('su', ['postgres', '-c', 'psql -q -t -A -d dahab_api'], { input: q, encoding: 'utf8' }).trim();
export const createUser = (id, email, name) => sql(`insert into auth.users(id,email,raw_user_meta_data) values ('${id}','${email}', jsonb_build_object('full_name','${name}'))`);
export const deleteUser = (id) => sql(`delete from auth.users where id='${id}'`);
