// Runs the shared isolation checks plus app-pattern tests against local PostgREST (see tests/api/setup-db.sh).
import { isolationChecks } from '../../scripts/verify/checks.mjs';
import { anonClient, createUser, deleteUser, sql, startProxy, userClient } from './harness.mjs';

const A = 'aaaaaaaa-1111-0000-0000-00000000000a', B = 'bbbbbbbb-2222-0000-0000-00000000000b';
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok }); if (!ok) console.error(`  FAIL: ${name}${detail ? ` (${detail})` : ''}`); };
const proxy = await startProxy();
try {
  deleteUser(A); deleteUser(B);
  createUser(A, 'a@test.invalid', 'User A'); createUser(B, 'b@test.invalid', 'User B');
  const a = userClient(A), b = userClient(B), anon = anonClient();
  await isolationChecks({ a, b, anon, uidA: A, uidB: B, check });
  const isolation = results.length;
  const { appPatternChecks } = await import('./app-patterns.mjs');
  await appPatternChecks({ a, b, uidA: A, uidB: B, check, sql });
  const failed = results.filter((r) => !r.ok);
  console.log(`${results.length - failed.length}/${results.length} checks passed (${isolation} isolation, ${results.length - isolation} app-pattern)`);
  process.exitCode = failed.length ? 1 : 0;
} finally { try { deleteUser(A); deleteUser(B); } catch { /* ignore */ } proxy.close(); }
