// Fails if the service role key could reach the browser or the repo. Run by `npm test`.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const problems = [];
const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

// 1. App code (everything that can be bundled) must never mention the service role key.
for (const f of walk('src')) {
  const t = readFileSync(f, 'utf8');
  if (/service_role|SERVICE_ROLE/i.test(t)) problems.push(`${f}: mentions the service role key`);
}
// 2. The key must never be exposed through a NEXT_PUBLIC_ variable anywhere.
for (const f of [...walk('src'), ...walk('scripts'), '.env.example', 'next.config.mjs'].filter(existsSync)) {
  if (/NEXT_PUBLIC_[A-Z_]*(SERVICE|SECRET|PRIVATE)/i.test(readFileSync(f, 'utf8'))) problems.push(`${f}: a NEXT_PUBLIC_ variable looks like a secret`);
}
// 3. Env files must be git-ignored, and .env.example must hold no real values.
const gi = existsSync('.gitignore') ? readFileSync('.gitignore', 'utf8') : '';
if (!/^\.env\*?$/m.test(gi) && !/^\.env\.local$/m.test(gi)) problems.push('.gitignore does not ignore .env files');
for (const line of readFileSync('.env.example', 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && m[2].trim() !== '') problems.push(`.env.example: ${m[1]} has a value; it must be empty`);
}
// 4. Nothing in the project root may look like a committed env file.
for (const f of readdirSync('.')) if (/^\.env(\..+)?$/.test(f) && f !== '.env.example') problems.push(`${f} exists in the project folder: do not commit or zip it`);

if (problems.length) { console.error('SECRET CHECK FAILED:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('secret check passed');
