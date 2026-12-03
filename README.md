# Andaza

A multi-user, multi-project profit and ad-performance platform for online businesses. Each user has a private workspace with any number of **projects** (one per business or store). Every project has its own products, costs, orders, ad campaigns, dashboard and settings, fully isolated by Postgres Row Level Security.

Andaza grew out of the DAHAB Ads Profitability & Testing Dashboard. All DAHAB functionality is preserved, and existing DAHAB data is migrated into a project automatically (see `docs/DEPLOYMENT.md`, "Upgrading from DAHAB").

**Stack:** Next.js 15 (App Router), TypeScript, Tailwind CSS 3, Recharts, Supabase (Auth, Postgres, Storage, RLS), Zod 4, React Hook Form, Vercel.

## Roadmap and status

| Stage | Scope | Status |
|---|---|---|
| 1 | **Multi-project foundation**: projects (name, website, business, industry, description, currency, time zone, logo), project picker, project-scoped routes and sidebar, per-project data and RLS, plans/limits, data migration, rename | **Built and tested (this delivery)** |
| 2 | Integration framework: encrypted credential storage, safe outbound requests, sync engine (locks, resumable runs, history), scheduled sync, integrations settings, disconnect/reconnect | Not started |
| 3 | WooCommerce: connect and test, import products (incl. variations), sync orders, status mapping, delivery-cost defaults | Not started |
| 4 | Meta Ads: OAuth, ad-account selection (several per project), sync campaigns / ad sets / ads / insights | **Campaign-level daily insights built** (ad set / ad level not yet) |
| 5 | Dashboard upgrades (product performance, monthly trends, cost per purchase), connection status on project cards, integration docs and security review | Not started |

**WooCommerce integration is available** (Integrations page: connect stores, sync products and orders). **Meta Ads integration is available** (sign in with Facebook, choose an ad account, daily campaign results imported; needs a Meta app, see "Meta Ads setup" in docs/DEPLOYMENT.md). Ad results can still be entered manually or by CSV.

## What has and has not been verified

| Area | Status |
|---|---|
| Financial logic (unit economics, ROAS, blended, winners, order profit, CSV import, dates incl. project time zones, dashboard, reports, PDF, validation) | **Unit-tested** (`npm test`, also run in 3 time zones) |
| Migration `0007` on a **populated** old-schema database: nothing lost, every row in the right project, `updated_at` untouched | **Tested** (`tests/upgrade/run.sh`), with a negative control |
| Project layer in Postgres: isolation between users and between one user's projects, cross-project integrity, immutable project, plan limits, plan self-upgrade blocked, logo-storage policies, cascade delete | **Tested on PostgreSQL 16** (`tests/projects.test.sql`) |
| The exact API calls the app makes (real `supabase-js` + PostgREST, row cap and paging included) | **Tested locally**: 135 checks (`npm run test:api`) |
| The real built Next.js server, every page, as different users (scoping, 404 for foreign projects, redirects) | **Tested locally**: 51 checks (`npm run test:ssr`), with a negative control that catches a missing project filter |
| Login/signup/reset emails against real Supabase Auth; logo upload against real Supabase Storage | **NOT tested** (no Supabase access from the build environment) |
| Row isolation on *your* Supabase project | **Script provided, not run by me**: `npm run verify:supabase -- --run` |
| Screens, charts, dark mode and mobile layout in a real browser | **NOT visually tested** |
| Deployment on Vercel | **NOT done** |

## Quick start

1. Create a Supabase project. In the SQL editor run `supabase/all-in-one.sql` once (new project only; existing DAHAB installs follow the upgrade guide instead).
2. `cp .env.example .env.local` and fill in the values (Project Settings, API).
3. Supabase, Authentication, URL Configuration: Site URL `http://localhost:3000`, Redirect URL `http://localhost:3000/auth/callback`.
4. `npm install`, `npm run dev`, open http://localhost:3000, sign up, create a project.
5. Optional: project Settings, *Load sample data* fills that project with clearly marked demo data (deletable in one click).

## How multi-tenancy works

- `projects` belong to a user (`projects.user_id`). Every business table has both `user_id` and `project_id`.
- **RLS**: owner-only policies on every table (`user_id = auth.uid()`), unchanged from DAHAB and extended to `projects`, `plan_limits`, and the private `project-logos` storage bucket (folder `<user_id>/<project_id>/`).
- **Integrity triggers**: a row's project must be its parent's project and must belong to the row's owner; `project_id` can never be changed (so related rows cannot be stranded); ad/ad-set/campaign hierarchies must agree.
- **Pages**: `/projects` (picker), `/projects/new`, `/account`, and `/p/<projectId>/<page>` for everything else. A project that does not exist or is not yours returns 404, never data.
- **Currency and time zone are per project.** "Today" and the date presets follow the project's time zone. Changing a project's currency relabels amounts; it never converts them.
- **Plans** (`profiles.plan`, `plan_limits`): the free plan allows 5 projects. The numbers are **placeholders** you can edit in the `plan_limits` table. Users cannot change their own plan (enforced in the database).
- Sharing a project with teammates is not built; the schema keeps ownership simple so a membership table can be added later.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Develop, production build, serve the build |
| `npm test` | All unit tests and the secret-leak scan (no database needed) |
| `npm run typecheck` | TypeScript check |
| `npm run test:api` | Local Postgres + PostgREST + real client (needs `postgresql` and the PostgREST binary; Linux, run as root; see `tests/api/run.sh`) |
| `npm run test:ssr` | Builds and runs the real Next.js server against that local stack and loads every page as different users |
| `sh tests/upgrade/run.sh` | Old-schema to new-schema upgrade test on a populated scratch database |
| `psql -f tests/projects.test.sql` / `tests/pre-projects.test.sql` | SQL tests for the project layer / the original DAHAB schema |
| `npm run verify:supabase -- --run` | Row-isolation check on **your** Supabase project with two throw-away users (run once without `--run` to see the plan) |
| `npm run db:bundle` | Rebuild `supabase/all-in-one.sql` from the migrations |
| `npm run check:secrets` | Fails if the service role key could reach the browser or git |

## Project structure

```
supabase/migrations/0001..0007_*.sql   schema, RLS, integrity, RPCs, sample data, projects layer
supabase/all-in-one.sql                all migrations in one paste (generated)
src/middleware.ts                      session refresh + route protection (fails closed)
src/app/(auth)/…                       login, signup, forgot/reset password
src/app/(app)/(workspace)/             /projects, /projects/new, /account
src/app/(app)/p/[projectId]/           dashboard, products, unit-economics, breakeven-roas, budget-calculator,
                                       ab-testing-planner, campaigns (+ /[id]), ad-performance, orders-returns,
                                       profitability-reports, integrations, settings
src/components/                        shell (sidebar, project switcher), project form, project context, UI primitives
src/lib/                               pure tested logic (calc, costs, rollup, orders, order-import, csv, dates,
                                       dashboard, campaign-report, pdf, schemas) + loaders and project helpers
tests/                                 unit tests, SQL tests, upgrade test, api/ (local PostgREST + SSR harness)
docs/                                  deployment (incl. DAHAB upgrade), security checklist, testing
```

## Financial rules

Unchanged from DAHAB (see `docs/TESTING.md` for worked examples): contribution before ads = net revenue minus variable non-advertising costs; breakeven ROAS = net revenue / contribution (shown as *not viable* when contribution is zero or negative); winning ROAS = breakeven x editable multiplier; blended economics use totals, never average prices; Meta-attributed results are stored apart from collected revenue; a successful sale is *delivered + collected*; each cost is entered once; ad rows are counted at one level only. The 2x multiplier and "price / 6" budget are your framework's defaults, never presented as industry standards. "Return on Ad Spend Margin" is defined as actual ROAS minus breakeven ROAS (the brief did not define it).

## Known limitations

- Meta Ads: campaign-level daily results only (no ad set / ad level yet, no budgets). Ad accounts in another currency use one fixed conversion rate you set. Not tested against the live Meta API (see docs/DEPLOYMENT.md); sign-ins last about 60 days. WooCommerce and Meta credentials are stored encrypted and server-only.
- Single owner per project; no teams, invitations or audit log yet. No billing; plans are a database foundation only.
- Logo upload is implemented but untested against real Supabase Storage (PNG/JPEG/WebP, 1 MB, private, shown via short-lived signed URLs).
- Tables show the first 200-300 rows; data is loaded in full per page (fine for thousands of rows).
- Password-reset and signup-confirmation links must be opened in the browser that requested them (PKCE).
- `npm audit` lists PostCSS advisories bundled inside Next 15 (build-time only; the fix needs Next 16).

## AI Advisor
Per-project page (`/p/<id>/ai-advisor`) using GPT-5.6 Luna through Replicate. Set `REPLICATE_API_TOKEN` (server-only). See docs/DEPLOYMENT.md.

## Customers (CRM)
Phase 1 of the CRM: customer database built from WooCommerce orders, identity matching, customer profiles with revenue and profit, consent log, CSV import/export. Plan and phases: `docs/CRM_PLAN.md`. Setup: "Customers / CRM, Phase 1" in docs/DEPLOYMENT.md.
