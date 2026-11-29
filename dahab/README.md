# DAHAB – Ads Profitability & Testing Dashboard

A Meta Ads profitability and A/B testing dashboard for a Pakistani e-commerce jewelry brand. It turns your real product costs, ad results and orders into breakeven ROAS, allowable CPA, winner decisions and net profit after advertising.

**Stack:** Next.js 15 (App Router), TypeScript, Tailwind CSS 3, Recharts, Lucide, Supabase (Auth, Postgres, Row Level Security), Zod 4, React Hook Form, Vercel.

## Read this first: what has and has not been verified

| Area | Status |
|---|---|
| Financial logic (unit economics, ROAS, blended, winners, order profit, CSV import, dates, dashboard totals, report model, PDF) | **Unit-tested** (`npm test`) |
| Database schema, RLS, integrity rules, RPC functions, sample data | **Tested on real PostgreSQL 16** (`tests/rls.test.sql`) |
| The exact API calls the app makes, through the real `supabase-js` client and PostgREST (incl. the 1,000-row cap and paging) | **Tested locally**, 95 checks (`npm run test:api`) |
| Production build, type check, secret-leak scan, server smoke test (logged-out redirects, security headers) | **Passed locally** |
| Login, signup, confirmation and password-reset emails against real Supabase Auth | **NOT tested** (no Supabase access from the build environment) |
| Row isolation on *your* Supabase project | **Script provided, not run by me**: `npm run verify:supabase` |
| Screens, charts, dark mode and mobile layout in a real browser | **NOT visually tested** (no browser available). One generated PDF was rendered and inspected |
| Deployment on Vercel | **NOT done**: follow `docs/DEPLOYMENT.md` |

Do not treat the app as production-ready until you have done the manual acceptance run in `docs/TESTING.md` and `npm run verify:supabase` passes on your project.

## Quick start

1. Create a Supabase project. In the SQL editor, run `supabase/all-in-one.sql` once.
2. `cp .env.example .env.local` and fill in the three values (Project Settings → API).
3. In Supabase → Authentication → URL Configuration: Site URL `http://localhost:3000`, add Redirect URL `http://localhost:3000/auth/callback`.
4. `npm install` then `npm run dev`, open http://localhost:3000, sign up.
5. Optional: Settings → *Load sample data* to see every screen populated (all marked `[SAMPLE]`, deletable in one click).

Deployment, security and testing: `docs/DEPLOYMENT.md`, `docs/SECURITY-CHECKLIST.md`, `docs/TESTING.md`.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Develop, production build, serve the build |
| `npm test` | All unit tests + secret-leak scan (no database needed) |
| `npm run typecheck` | TypeScript check |
| `npm run test:api` | Local Postgres + PostgREST + real client (needs `postgresql` and the PostgREST binary; Linux, run as root; see `tests/api/run.sh`) |
| `psql -f tests/rls.test.sql` | SQL-level RLS/integrity tests on a scratch database |
| `npm run verify:supabase` | Row-isolation check on **your** Supabase project with two throw-away users (reads `.env.local`; run it once to see the plan, then `npm run verify:supabase -- --run`) |
| `npm run db:bundle` | Rebuild `supabase/all-in-one.sql` from the migrations |
| `npm run check:secrets` | Fails if the service role key could reach the browser or git |

## Project structure

```
supabase/migrations/0001..0006_*.sql   schema, RLS, integrity triggers, RPCs, sample data
supabase/all-in-one.sql                all migrations in one paste (generated)
src/middleware.ts                      session refresh + route protection (fails closed)
src/app/(auth)/…, auth/callback, reset-password   login, signup, forgot/reset password
src/app/(app)/                         dashboard, products, unit-economics, breakeven-roas, budget-calculator,
                                       ab-testing-planner, campaigns (+ /[id] results), ad-performance,
                                       orders-returns, profitability-reports, settings
src/lib/                               pure, tested logic: calc, costs, rollup, orders, order-import, csv,
                                       dates, dashboard, campaign-report, pdf, schemas, money
tests/                                 unit tests, rls.test.sql, api/ (local PostgREST harness)
scripts/                               verify-supabase, check-secrets, bundle-sql
docs/                                  deployment, security checklist, testing
```

## Financial rules (the decisions that determine your numbers)

- **Contribution before ads** = net revenue − variable non-advertising costs. **Max allowable CPA** = contribution. **Breakeven ROAS** = net revenue ÷ contribution. If contribution ≤ 0 the product is shown as *not viable* (never a misleading ROAS or a divide-by-zero).
- **Winning ROAS** = breakeven × multiplier (default 2x, editable). The 2x rule and "price ÷ 6" budget are *your framework's defaults*, labelled as such, never as industry standards.
- **Blended economics** always use totals (total revenue ÷ total contribution), never an average of product prices.
- **Meta-attributed vs collected**: ad results are stored separately from orders and never treated as revenue.
- **Successful sale** = status *delivered* AND payment *collected* (or partially refunded). Pending, cancelled, returned, RTO, unpaid and fully refunded orders add no revenue.
- Courier, RTO, return and fee costs count on every order they were entered on (they were really paid). Product cost counts for sales only (toggle to write off returned/RTO goods). Refunds only reduce revenue on counted sales. Shipping charged to customers counts as revenue (toggle).
- Each cost can be entered once per product/order (database-enforced), so nothing is double counted. Ad rows are one per campaign/ad set/ad per day, and totals use the highest level present, so levels are never summed together.
- **Confirmed winner** needs ROAS ≥ target AND your minimum purchases, spend and days AND positive estimated contribution after ads. It is a testing label, not a profit guarantee.
- **Return on Ad Spend Margin** (dashboard) is defined here as *actual ROAS − breakeven ROAS*. The brief did not define it; change it if you meant something else.
- **Currency**: PKR by default. Changing the preferred currency changes labels and formatting only. **Amounts are not converted.**
- Full precision is kept internally; values are rounded to 2 decimals only when displayed.

## Requirements coverage

| # | Requirement | Status |
|---|---|---|
| 1 | Stack, responsive layout, reusable components, validation, README, migrations | Done. UI primitives are hand-written in shadcn/ui style (the shadcn CLI was not run) |
| 2 | Auth: signup/login/logout/forgot/reset, protected routes, sessions, profile, RLS | Built and DB-tested; **live Auth flows untested**. Changing email is not supported |
| 3 | Dashboard: 10 KPIs, 7 date filters, 5 chart types | Done |
| 4 | Products: add/edit/delete, per-product price and costs, status | Done. Product image is a URL field only (no upload) |
| 5 | Unit economics: 12 cost lines, 3 bases, formulas, max CPA | Done |
| 6 | Breakeven ROAS with explanations and not-viable guard | Done |
| 7 | Winning ROAS multiplier presets/custom, 4 indicators | Done |
| 8 | Per-product vs blended economics | Done: scenario mix on Breakeven page, real blended on Dashboard/Profit |
| 9 | Budget calculator, optional price ÷ 6 heuristic, custom budget check | Done |
| 10 | AB planner (default 1/5/3, all fields, creative comparison) | Done |
| 11 | Ad performance tracker, auto KPIs, attributed ≠ collected | Done (manual entry; no CSV import for ads, no Meta API) |
| 12 | Orders: manual + CSV import, COD funnel, returns/RTO costs | Done. Discounts are per order, not per item |
| 13 | Campaign profit calculator | Done |
| 14 | Results, winner system with configurable minimums, warnings | Done |
| 15 | Persistence, CSV export, PDF per campaign, history | Done. History = period comparison, 6-month trend, snapshots |
| 16 | Premium design, light default, optional dark | Done, **not visually verified in a browser** |
| 17 | 11 sidebar sections | Done |
| 18 | Accuracy rules | Done (see above) |
| 19 | 12 normalized tables, FKs, indexes, constraints, RLS, seed | Done. Seed is in-app (Settings), not a CLI script |
| 20 | Deployment package and guides | Done; deployment itself not performed |

## Known limitations

- Tables show the first 200–300 rows (filters narrow them); data is loaded in full per page, which is fine for thousands of rows but not for very large histories.
- No audit log, no account deletion screen, no two-factor UI (Supabase supports TOTP; the app does not expose it).
- Password-reset and signup-confirmation links must be opened in the **same browser** that requested them (PKCE).
- `npm audit` reports advisories in Next's bundled PostCSS (build-time only; fix needs Next 16). See `docs/SECURITY-CHECKLIST.md`.
- A strict script-src Content-Security-Policy is not set (explained in the checklist).
