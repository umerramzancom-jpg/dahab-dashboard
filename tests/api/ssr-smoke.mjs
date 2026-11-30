// Runs the REAL built Next.js server against the local Supabase-style stack and loads every page as different users.
// Proves: server components + queries work, pages are scoped to their project, other users get 404, logged-out users are redirected.
import { execSync, spawn } from 'node:child_process';
import { createServerClient } from '@supabase/ssr';
import { ANON_KEY, URL_, createUser, deleteUser, startProxy, userClient, userJwt } from './harness.mjs';

const A = 'aaaaaaaa-3333-0000-0000-00000000000a', B = 'bbbbbbbb-4444-0000-0000-00000000000b', PORT = 3115, BASE = `http://127.0.0.1:${PORT}`;
const results = []; const check = (name, ok, detail) => { results.push(ok); if (!ok) console.error(`  FAIL: ${name}${detail ? ` (${detail})` : ''}`); };
const env = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: URL_, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON_KEY };

async function cookieFor(uid, name) {   // the session cookie, written by the real @supabase/ssr code
  const jar = {};
  const c = createServerClient(URL_, ANON_KEY, { cookies: { getAll: () => Object.entries(jar).map(([n, value]) => ({ name: n, value })), setAll: (l) => l.forEach(({ name: n, value }) => { jar[n] = value; }) } });
  const { error } = await c.auth.setSession({ access_token: userJwt(uid, { email: `${name}@test.invalid`, user_metadata: { full_name: name } }), refresh_token: 'unused' });
  if (error) throw new Error(`could not forge session: ${error.message}`);
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}
const get = async (path, cookie) => { const r = await fetch(BASE + path, { headers: cookie ? { cookie } : {}, redirect: 'manual' }); return { status: r.status, loc: r.headers.get('location'), html: r.status < 300 || r.status === 404 ? await r.text() : '' }; };

const proxy = await startProxy();
let server;
try {
  deleteUser(A); deleteUser(B);
  createUser(A, 'ann@test.invalid', 'Ann'); createUser(B, 'bob@test.invalid', 'Bob');
  const a = userClient(A), b = userClient(B);
  const mkp = async (c, uid, name, cur, tz) => (await c.from('projects').insert({ user_id: uid, name, currency: cur, timezone: tz, website_url: `https://${name.toLowerCase().replace(/\W+/g, '')}.example` }).select('id').single()).data.id;
  const A1 = await mkp(a, A, 'Ann Jewelry', 'PKR', 'Asia/Karachi'), A2 = await mkp(a, A, 'Ann Second Shop', 'USD', 'America/New_York'), B1 = await mkp(b, B, 'Bob Store', 'EUR', 'Europe/Berlin');
  check('sample data loads into project 1', !(await a.rpc('seed_sample_data', { p_project_id: A1 })).error);
  const c2 = (await a.from('campaigns').insert({ user_id: A, project_id: A2, name: 'Second-shop campaign' }).select('id').single()).data.id;
  const c1 = (await a.from('campaigns').select('id').eq('project_id', A1)).data[0].id;
  await a.from('saved_reports').insert({ user_id: A, project_id: A1, title: 'Frozen snapshot', kind: 'unit_economics', snapshot: { result: { contribution: 5, breakevenRoas: 2 } } });

  console.log('building the app against the local stack (about a minute)...');
  execSync('npx next build', { env, stdio: 'ignore', cwd: new URL('../..', import.meta.url).pathname });
  let log = '';
  server = spawn('npx', ['next', 'start', '-p', String(PORT)], { env, cwd: new URL('../..', import.meta.url).pathname, detached: true });
  server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 40; i++) { try { await fetch(BASE + '/login'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

  const ca = await cookieFor(A, 'Ann'), cb = await cookieFor(B, 'Bob');
  // ---- logged out
  for (const p of ['/projects', '/projects/new', '/account', `/p/${A1}/dashboard`, `/p/${A1}/products`]) { const r = await get(p); check(`logged out: ${p} redirects to /login`, r.status === 307 && r.loc?.endsWith('/login'), `${r.status} ${r.loc}`); }
  check('logged out: /login renders', (await get('/login')).html.includes('Log in'));
  // ---- the project list
  let r = await get('/projects', ca);
  check('A: project list shows both of A\'s projects', r.status === 200 && r.html.includes('Ann Jewelry') && r.html.includes('Ann Second Shop'), String(r.status));
  check('A: project list shows website host, currency and time zone', r.html.includes('annjewelry.example') && r.html.includes('Asia/Karachi') && r.html.includes('PKR'));
  check("A: project list never shows B's project", !r.html.includes('Bob Store'));
  check('A: Add new project button present', r.html.includes('Add new project'));
  r = await get('/projects', cb);
  check("B: project list shows only B's project", r.html.includes('Bob Store') && !r.html.includes('Ann Jewelry') && !r.html.includes('Ann Second Shop'));
  // ---- every project page renders for the owner
  const pages = ['dashboard', 'products', 'unit-economics', 'breakeven-roas', 'budget-calculator', 'ab-testing-planner', 'campaigns', 'ad-performance', 'orders-returns', 'profitability-reports', 'integrations', 'settings', `campaigns/${c1}`];
  for (const pg of pages) { const x = await get(`/p/${A1}/${pg}`, ca); check(`A: /p/<project 1>/${pg.replace(c1, '<id>')} renders`, x.status === 200, `${x.status}`); }
  check('A: new project and account pages render', (await get('/projects/new', ca)).status === 200 && (await get('/account', ca)).status === 200);
  // ---- content is scoped to the project
  const prods1 = (await get(`/p/${A1}/products`, ca)).html, prods2 = (await get(`/p/${A2}/products`, ca)).html;
  check('project 1 products page shows project 1 data', prods1.includes('[SAMPLE] Stud Earrings') && prods1.includes('[SAMPLE] Pendant Set'));
  check("project 2 (same user) products page does NOT show project 1's data", prods2.includes('No products yet') && !prods2.includes('[SAMPLE]'));
  check('orders page shows project orders', (await get(`/p/${A1}/orders-returns`, ca)).html.includes('SAMPLE-1001'));
  check("project 2 orders page is empty of project 1's orders", !(await get(`/p/${A2}/orders-returns`, ca)).html.includes('SAMPLE-1001'));
  check('campaigns page lists the campaign of its own project only', (await get(`/p/${A1}/campaigns`, ca)).html.includes('[SAMPLE] Audience Test') && !(await get(`/p/${A1}/campaigns`, ca)).html.includes('Second-shop campaign'));
  check('campaign results page shows the campaign', (await get(`/p/${A1}/campaigns/${c1}`, ca)).html.includes('[SAMPLE] Audience Test'));
  check('reports page lists the snapshot of its own project', (await get(`/p/${A1}/profitability-reports`, ca)).html.includes('Frozen snapshot') && !(await get(`/p/${A2}/profitability-reports`, ca)).html.includes('Frozen snapshot'));
  check('sidebar shows the project name and its switcher', prods1.includes('Ann Jewelry') && prods1.includes('Switch project'));
  // ---- other users and bad ids get 404, never data
  for (const pg of ['dashboard', 'products', 'orders-returns', 'settings', 'integrations']) { const x = await get(`/p/${A1}/${pg}`, cb); check(`B gets 404 for A's /${pg}`, x.status === 404 && !x.html.includes('SAMPLE') && !x.html.includes('Ann Jewelry'), `${x.status}`); }
  check('A cannot open a campaign of project 2 through project 1 (404)', (await get(`/p/${A1}/campaigns/${c2}`, ca)).status === 404);
  check("B cannot open A's campaign (404)", (await get(`/p/${B1}/campaigns/${c1}`, cb)).status === 404);
  check('non-UUID project id gives 404', (await get('/p/not-a-uuid/dashboard', ca)).status === 404);
  check('unknown project id gives 404', (await get('/p/00000000-0000-0000-0000-000000000000/dashboard', ca)).status === 404);
  // ---- old URLs
  for (const p of ['/dashboard', '/products', '/campaigns/abc', '/orders-returns']) { const x = await get(p, ca); check(`old URL ${p} redirects to /projects`, x.status === 307 && x.loc?.endsWith('/projects'), `${x.status} ${x.loc}`); }
  check('old /settings redirects to /account', (await get('/settings', ca)).loc?.endsWith('/account'));
  check('logged-in user is moved off /login to /projects', (await get('/login', ca)).loc?.endsWith('/projects'));
  check('security headers present', (await fetch(BASE + '/login')).headers.get('x-frame-options') === 'DENY');
  check('the server logged no render errors', !/⨯|Error:|unhandled/i.test(log), log.split('\n').filter((l) => /⨯|Error:/i.test(l)).slice(0, 3).join(' | '));
} finally {
  if (server) { try { process.kill(-server.pid, 'SIGKILL'); } catch { /* already stopped */ } }   // the whole process group: npx and the server it started
  try { deleteUser(A); deleteUser(B); } catch { /* ignore */ } proxy.close();
}
const failed = results.filter((x) => !x).length;
console.log(`${results.length - failed}/${results.length} SSR checks passed`);
process.exit(failed ? 1 : 0);
