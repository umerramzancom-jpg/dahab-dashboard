# Testing

## Automated (what each covers)
| Command | Covers |
|---|---|
| `npm test` | `calc` (unit economics, ROAS, blended, winner rules, budgets), `costs` (input validation), `rollup` (no double counting), `orders` (funnel, successful-sale rule, profit), `import` (CSV parser + order import validation), `dashboard` (date presets, totals reconcile to daily series), `campaign-report`, `pdf`, `schemas` (all form validation), and the secret-leak scan |
| `npm run typecheck`, `npm run build` | Types and production build |
| `psql -f tests/rls.test.sql` (scratch DB) | RLS isolation, ownership triggers, hierarchy checks, duplicate guards, atomic RPCs, sample data load/delete without touching real data |
| `npm run test:api` | 95 checks through the real `supabase-js` client against PostgREST: isolation (60) and the exact calls the app makes (35): payload shapes, error codes the UI relies on, numeric types, the 1,000-row cap and paging, bulk inserts, cascades |
| `npm run verify:supabase -- --run` | The 60 isolation checks on **your** project, with real Auth users |

Negative controls were run: removing a migration, or disabling RLS on two tables, makes the suites fail as expected.

## Manual acceptance run (on the live URL; not yet done by anyone)
Tick each one.

### Authentication
- [ ] Sign up with a new email, receive the confirmation email, confirm, log in.
- [ ] Wrong password shows an error; logout returns to /login; visiting /dashboard while logged out redirects to /login.
- [ ] Forgot password: request, open the link **in the same browser**, set a new password, log in with it.
- [ ] Refresh and close/reopen the browser: still logged in. Settings: change name/business/currency, reload: saved.

### Isolation (two browsers or one normal + one private window)
- [ ] Create a second account. It sees none of the first account's products, orders or campaigns (empty lists, zero KPIs).

### Financial spot checks (worked examples)
- [ ] Product price 1,000 with a fixed cost of 600: contribution 400, margin 40%, max CPA 400, breakeven ROAS 2.50x; winning ROAS at 2x is 5.00x; at 1.5x is 3.75x.
- [ ] Set the cost to 1,000 or more: "Not viable", no ROAS shown.
- [ ] Add a 10% of selling price cost and a 5% of order revenue cost with a 100 discount on a 1,000 product: costs 100 + 45, contribution 755.
- [ ] Budget: price 1,200 → heuristic 200 per ad set; 5 ad sets → 1,000/day; 7 days → 7,000.
- [ ] Orders (set status/payment): an order that is *delivered + collected* appears in revenue; *delivered + unpaid*, *pending*, *cancelled*, *returned*, *RTO* do not. RTO/return/delivery costs entered on them still reduce profit.
- [ ] Ad rows at ad level for two ads in one ad set: the ad set total equals their sum, not double.
- [ ] A 6x ROAS with 3 purchases is "Potential winner", not "Confirmed testing winner".
- [ ] Load sample data: Dashboard shows revenue, spend and profit for the last 30 days; campaign results show winners; Delete sample data returns everything to empty without touching your own rows.

### Edge cases
- [ ] Empty account: every page loads with friendly empty states (no NaN, Infinity or crashes).
- [ ] Zero ad spend, zero purchases, zero orders in range: metrics show "—".
- [ ] Negative, blank and text inputs in every number field are rejected with a message.
- [ ] End date before start date is rejected (campaign form, dashboard custom range).
- [ ] Duplicate SKU, duplicate order ID, duplicate ad-row for the same day: friendly messages.

### CSV and PDF
- [ ] Orders: download the template, import it (valid), re-import (all skipped), import a file with a bad date (that order is rejected and listed, others import).
- [ ] Export CSV from Products, Orders, Ad Performance, Dashboard, Campaign results; open in Excel/Sheets; numbers are numbers, no corrupted characters.
- [ ] Download a campaign PDF: figures match the screen.

### Responsive and visual
- [ ] At 375 px wide (phone): sidebar becomes a menu, tables scroll sideways, forms are usable, charts fit.
- [ ] Tablet and desktop widths look right; dark-mode toggle works and stays after reload; text stays readable in both modes.

### Deployment
- [ ] `npm run build` passes locally; the Vercel build is green; the live site works over HTTPS; redirect URLs are set.
