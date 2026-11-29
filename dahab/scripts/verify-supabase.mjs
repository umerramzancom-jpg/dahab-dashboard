// Verifies row isolation on YOUR Supabase project, end to end, with two throw-away users.
//   npm run verify:supabase            (reads .env.local)
// Needs NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY in .env.local.
// The service role key is used ONLY here, on your own computer, to create and delete the two test users.
// Run it against a project you are happy to write temporary test rows to (they are removed afterwards).
import { createClient } from '@supabase/supabase-js';
import { isolationChecks } from './verify/checks.mjs';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const missing = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'].filter((k) => !process.env[k]);
if (missing.length) { console.error(`Missing in .env.local: ${missing.join(', ')}`); process.exit(2); }
if (!process.argv.includes('--run')) {
  console.log(`Project: ${new URL(url).host}\nThis creates two temporary users (rls-test-*@dahab-test.invalid), writes test rows, checks isolation, then deletes everything.\nRe-run with --run to proceed:  npm run verify:supabase`);
  process.exit(0);
}
const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(url, serviceKey, opts);
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`); };
const stamp = Date.now(), pw = `Tmp-${stamp}-aA1!`;
const ids = [];
try {
  const make = async (tag) => {
    const { data, error } = await admin.auth.admin.createUser({ email: `rls-test-${tag}-${stamp}@dahab-test.invalid`, password: pw, email_confirm: true, user_metadata: { full_name: `RLS ${tag}` } });
    if (error) throw new Error(`Could not create test user ${tag}: ${error.message}`);
    ids.push(data.user.id);
    const c = createClient(url, anonKey, opts);
    const { error: e2 } = await c.auth.signInWithPassword({ email: data.user.email, password: pw });
    if (e2) throw new Error(`Could not sign in test user ${tag}: ${e2.message}`);
    return { id: data.user.id, client: c };
  };
  const A = await make('a'), B = await make('b');
  check('signup trigger created a profile for each test user', (await admin.from('profiles').select('id').in('id', [A.id, B.id])).data?.length === 2);
  await isolationChecks({ a: A.client, b: B.client, anon: createClient(url, anonKey, opts), uidA: A.id, uidB: B.id, check });
} catch (e) {
  check('setup', false, e.message);
} finally {
  for (const id of ids) await admin.auth.admin.deleteUser(id);
  if (ids.length) {
    let left = 0;
    for (const t of ['products', 'campaigns', 'orders', 'budget_plans', 'saved_reports', 'daily_ad_metrics', 'profiles']) {
      const col = t === 'profiles' ? 'id' : 'user_id';
      const r = await admin.from(t).select('id', { count: 'exact', head: true }).in(col, ids); left += r.count ?? 0;
    }
    check('test users and all their rows were cleaned up', left === 0, `${left} rows left`);
  }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.${failed.length ? ' ISOLATION IS NOT SAFE. Do not go live until every check passes.' : ' Row isolation verified.'}`);
process.exit(failed.length ? 1 : 0);
