# Production security checklist (ProfitPilot)

Tick each box yourself. "Built in" means the code or schema does it; "You must" means a setting only you can change. Items marked ⚠ are known gaps.

## Secrets
- [ ] `.env.local` is not in git (`git status`; `.gitignore` already excludes `.env*`). Built in: `npm run check:secrets` fails if it finds `.env` files, a service-role mention in `src/`, or a value in `.env.example`.
- [ ] Vercel has **only** `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. The service role key is not in Vercel.
- [ ] The repository is private. If a key was ever committed or shared, rotate it in Supabase.

## Database and RLS
- [ ] Built in: RLS enabled on all 12 tables, owner-only policies, `user_id` on every row, child rows must belong to the same owner as their parent (trigger), one cost row per type, one ad-metrics row per entity per day, check constraints on statuses, amounts and dates.
- [ ] Built in: all RPC functions run as the caller (`SECURITY INVOKER`) and are not executable by logged-out users. The only `SECURITY DEFINER` function is `handle_new_user` (creates the profile row at signup, fixed search_path).
- [ ] You must: run `npm run verify:supabase -- --run` on the live project: every check PASS.
- [ ] You must: after every migration, run in the SQL editor and expect zero rows: `select tablename from pg_tables where schemaname='public' and not rowsecurity;`
- [ ] You must: never use the Supabase dashboard "disable RLS" toggle, and never create public tables without RLS.

## Multi-tenancy (projects)
- [ ] Built in: every business table carries `user_id` and `project_id`; RLS is owner-only on all of them, on `projects`, and on the `project-logos` storage bucket (folder `<user_id>/<project_id>/`).
- [ ] Built in: triggers force a row's project to be its parent's project and to belong to the row's owner; `project_id` cannot be changed after creation; foreign or non-existent projects return 404, never data.
- [ ] Built in: users cannot change their own plan (database trigger) and cannot insert or delete their own profile row; plan limits are read-only to users.
- [ ] Built in: logos are stored in a **private** bucket (PNG/JPEG/WebP, 1 MB, no SVG) and shown through short-lived signed URLs.
- [ ] You must: confirm in the Supabase dashboard that the `project-logos` bucket is **not** public, and run `npm run verify:supabase -- --run`.
- [ ] ⚠ Project creation races could exceed the plan limit by one under concurrent requests (low impact; tighten before charging for plans).
- [ ] ⚠ Single owner per project; sharing and roles are not built.
- Planned for the integration stages: integration credentials and OAuth tokens encrypted at rest with a server-only key, never readable by the browser or by the Supabase API; outbound requests to store URLs blocked from private networks; OAuth state and CSRF protection; service-role access limited to server-only sync code.

## Authentication
- [ ] You must: Confirm email ON; minimum password length 8+; custom SMTP configured.
- [ ] You must: redirect URLs are exact (no wildcards): localhost and your real domain only.
- [ ] You must: if only you use the app, disable public sign-ups after creating your account; otherwise enable CAPTCHA.
- [ ] Built in: passwords are handled only by Supabase Auth (never stored in the app database); sessions refresh in middleware and fail closed if Supabase is unreachable; the auth callback only redirects to same-site paths.
- [ ] ⚠ No two-factor UI in the app (Supabase supports TOTP MFA; not exposed here). Use a strong unique password and a password manager.
- [ ] ⚠ Email change and account deletion screens are not built.

## Hosting
- [ ] You must: Vercel Deployment Protection on for previews, or previews use a separate test Supabase project.
- [ ] You must: use HTTPS only (Vercel default); add the custom domain's callback URL to Supabase.
- [ ] Built in: security headers (X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy, HSTS, and a `frame-ancestors/base-uri/form-action/object-src` CSP). `X-Powered-By` removed.
- [ ] ⚠ No script-src CSP: the app uses Next.js inline scripts and a tiny inline theme script, and a nonce-based CSP could not be browser-tested here. Adding one is a worthwhile hardening step once you can test in a browser.

## Application
- [ ] Built in: all inputs validated (Zod in the browser, CHECK constraints and triggers in the database, so bypassing the browser does not bypass validation).
- [ ] Built in: CSV import is strict and all-or-nothing, capped at 5,000 rows / 5 MB; CSV export neutralises spreadsheet formulas (`=`, `+`, `-`, `@`).
- [ ] Built in: React escapes all rendered text; the only `dangerouslySetInnerHTML` is a fixed theme-flash script with no user data.
- [ ] Built in: user-supplied URLs (product image, ad destination) must be http(s); the app does not render product images or fetch those URLs.

## Dependencies
- [ ] Run `npm audit` before each release. At the time of writing:
  - Zod was upgraded to 4.x (fixes the advisory).
  - ⚠ `npm audit` still lists PostCSS advisories bundled inside Next 15. They concern processing attacker-controlled CSS at build time; this app does not process user CSS. The fix requires Next 16 (a major upgrade). Plan the upgrade and re-run all tests and a browser check.
- [ ] Keep `package-lock.json` committed so Vercel builds the exact tested versions.

## Data and privacy
- [ ] This app stores business-sensitive financial data (costs, revenue, customer references). Customer references should be a code or first name, not phone numbers or addresses, unless you accept responsibility for protecting them.
- [ ] You must: check your Supabase plan's backup and retention options; export CSVs periodically.
- [ ] ⚠ No audit log of who changed what (single-owner use assumed).

## Incident basics
- Key leaked: rotate keys in Supabase → Project Settings → API; redeploy with the new anon key.
- Suspected data exposure: run `npm run verify:supabase -- --run`, review Auth logs, reset passwords.
