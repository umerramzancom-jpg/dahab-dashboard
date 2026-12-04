// Fails if a secret could reach the browser or the repository. Run by `npm test`.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const problems = [];
const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; }) : []);
const src = walk('src').filter((f) => /\.(ts|tsx|js|jsx|mjs)$/.test(f));
const read = (f) => readFileSync(f, 'utf8');

// 1. Server-only secrets may be named only in server code: src/lib/server/*, API routes, and the crypto module that reads the key.
const SERVER_OK = (f) => f.startsWith('src/lib/server/') || f.startsWith('src/app/api/') || f === 'src/lib/integrations/crypto.ts';
const SECRET_NAMES = /SERVICE_ROLE|service_role|INTEGRATION_ENCRYPTION_KEY|CRON_SECRET|META_APP_SECRET|REPLICATE_API_TOKEN/;
for (const f of src) if (SECRET_NAMES.test(read(f)) && !SERVER_OK(f)) problems.push(`${f}: mentions a server-only secret outside server code`);
// 2. The service role key itself is read in exactly one place.
for (const f of src) if (/SUPABASE_SERVICE_ROLE_KEY/.test(read(f)) && !['src/lib/server/admin.ts', 'src/lib/server/env.ts'].includes(f)) problems.push(`${f}: reads SUPABASE_SERVICE_ROLE_KEY (only src/lib/server/admin.ts and env.ts may)`);
// 3. Everything in src/lib/server must be marked server-only (the build then fails if a client component imports it).
for (const f of src.filter((x) => x.startsWith('src/lib/server/'))) if (!/^import 'server-only';/m.test(read(f))) problems.push(`${f}: missing import 'server-only'`);
// 4. Client components must never import server code or the encryption module.
for (const f of src) {
  const t = read(f);
  if (/^['"]use client['"]/m.test(t.split('\n').slice(0, 3).join('\n')) && /(@\/lib\/server\/|integrations\/crypto|node:crypto|server-only)/.test(t)) problems.push(`${f}: a client component imports server-only code`);
}
// 5. No NEXT_PUBLIC_ variable may look like a secret.
for (const f of [...src, ...walk('scripts'), '.env.example', 'next.config.mjs', 'vercel.json'].filter(existsSync)) if (/NEXT_PUBLIC_[A-Z_]*(SERVICE|SECRET|PRIVATE|ENCRYPTION|CRON)/i.test(read(f))) problems.push(`${f}: a NEXT_PUBLIC_ variable looks like a secret`);
// 6. Env files must be git-ignored; the template must hold no values; no real env file may be in the folder (it would be zipped/committed).
const gi = existsSync('.gitignore') ? read('.gitignore') : '';
if (!/^\.env\*?$/m.test(gi) && !/^\.env\.local$/m.test(gi)) problems.push('.gitignore does not ignore .env files');
for (const line of read('.env.example').split('\n')) { const m = line.match(/^([A-Z_]+)=(.*)$/); if (m && m[2].trim() !== '') problems.push(`.env.example: ${m[1]} has a value; it must be empty`); }
for (const f of readdirSync('.')) if (/^\.env(\..+)?$/.test(f) && f !== '.env.example') problems.push(`${f} exists in the project folder: do not commit or zip it`);
// 7. API routes that change state must go through the shared handler (auth + same-origin + size limit); the cron route must check its secret.
for (const f of walk('src/app/api').filter((x) => x.endsWith('route.ts'))) {
  const t = read(f);
  if (f.endsWith('cron/sync/route.ts')) { if (!/CRON_SECRET/.test(t) || !/timingSafeEqual/.test(t)) problems.push(`${f}: cron route must verify CRON_SECRET in constant time`); }
  else if (f.endsWith('api/track/route.ts')) { if (!/handleTrack\(req\)/.test(t)) problems.push(`${f}: tracking route must use handleTrack()`); }
  else if (f.endsWith('cron/email/route.ts')) { if (!/CRON_SECRET/.test(t) || !/timingSafeEqual/.test(t)) problems.push(`${f}: cron route must verify CRON_SECRET in constant time`); }
  else if (f.includes('api/unsubscribe/')) { if (!/handleUnsubscribe\(req/.test(t)) problems.push(`${f}: unsubscribe route must use handleUnsubscribe()`); }
  else if (f.includes('api/webhooks/')) { if (!/handle(Webhook|ResendHook|WhatsappHook|SpinHook)\(req/.test(t)) problems.push(`${f}: webhook route must use handleWebhook() (signature check)`); }
  else if (f.endsWith('ai/ask/route.ts')) { if (!/handleAsk\(req\)/.test(t)) problems.push(`${f}: AI route must use handleAsk() (same-origin, login, rate limit)`); }
  else if (/export const POST/.test(t) && !/handle\(req/.test(t)) problems.push(`${f}: POST route does not use the shared handle() wrapper`);
}

if (problems.length) { console.error('SECRET CHECK FAILED:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('secret check passed');
