# Deployment guide: Supabase + Vercel (Andaza)

Time needed: about 30–45 minutes. Nothing here has been run by me against your accounts, so follow it in order and use the checks at each step.

## 0. Before you start
- Node.js 20.9+ locally (`node -v`), a GitHub account, a Supabase account, a Vercel account.
- Keep **two** Supabase projects if you can: one for testing (`dahab-dev`) and one for real data (`dahab-prod`). Vercel preview deployments should use the test project (see step 8).

## 1. Create the Supabase project
1. supabase.com → New project. Choose the region closest to you (check the region list; a South Asia option may be available), set a strong database password and **store it in a password manager**.
2. Wait until the project is ready.

## 2. Create the database
1. SQL Editor → New query → paste the whole of `supabase/all-in-one.sql` → Run. It must finish with no error. (Already running the single-project DAHAB version? Do **not** do this; follow "Upgrading from DAHAB" below.)
2. Table Editor should now list 14 tables: profiles, plan_limits, projects, products, product_costs, campaigns, ad_sets, ads, daily_ad_metrics, orders, order_items, order_costs, budget_plans, saved_reports. Storage should show a **private** bucket named `project-logos`.
3. Run this query. It must return **zero rows** (every table has RLS on):
```sql
select tablename from pg_tables where schemaname = 'public' and not rowsecurity;
```
Later schema changes: run only the new migration file(s) in order. Never re-run `all-in-one.sql` on a database with data.

## Upgrading from DAHAB (single-project) to Andaza
Do this if you already run the previous version with real data. The migration `0007_projects.sql` is one transaction: if anything fails nothing changes.
1. **Back up first.** Export CSVs from the old app (Products, Orders, Ad Performance, Dashboard) and, if your plan offers it, take a Supabase backup.
2. Run `supabase/migrations/0007_projects.sql` in the SQL Editor (only this file; 0001-0006 are already applied).
3. What it does to your data: every user who already has data gets **one project**, named after their business name (or "My business"), with their previous preferred currency, and time zone `Asia/Karachi` for PKR (otherwise `UTC`; edit it in project Settings). All products, costs, campaigns, ad sets, ads, ad results, orders, budget plans and snapshots are moved into that project. Nothing is deleted or rewritten. New users start with no project and create their own.
4. Check it: `select name, currency, timezone from projects;` shows one project per existing user, and `select count(*) from products where project_id is null;` returns 0 (the migration enforces this).
5. **Deploy the new code immediately after step 2.** The old app cannot save data once the migration has run (every row now needs a project), so keep the gap short. Existing logins keep working.
6. Open `/projects`. Your old data is in your first project. Old bookmarks such as `/dashboard` redirect to the project list.
7. Run `npm run verify:supabase -- --run` and the manual acceptance list in `docs/TESTING.md`.

## 3. Configure authentication (Authentication section of the dashboard)
Menu names change between Supabase releases; look for the equivalent setting.
- **Providers → Email**: enabled. Turn **Confirm email ON** for production (OFF is convenient only for local testing).
- **Password**: set minimum length to 8 or more (the app already requires 8–72 characters).
- **URL Configuration**: Site URL = your production URL (use `http://localhost:3000` until you deploy). Add Redirect URLs: `http://localhost:3000/auth/callback` and, after deployment, `https://YOUR-APP.vercel.app/auth/callback` (and your custom domain's `/auth/callback`). Use exact URLs, not wildcards.
- **SMTP**: Supabase's built-in email sender is for testing and is heavily rate-limited. Before real use, configure custom SMTP (for example Resend, Brevo or SendGrid) so confirmation and reset emails reliably arrive.
- Consider enabling CAPTCHA protection (Turnstile or hCaptcha) under Auth settings if sign-ups are public. If only you will use the app, **disable new sign-ups** after creating your account.

## 3b. Get your keys
Project Settings → API (or API Keys): copy the **Project URL**, the **anon / publishable key**, and the **service_role / secret key**.
- The anon key is safe in the browser **only because RLS is on**.
- The service role key bypasses RLS. It is used **only** by `npm run verify:supabase` on your own computer. Do **not** add it to Vercel, do not commit it, do not paste it into chats. If it ever leaks, rotate it in Supabase immediately.

## 4. Run locally
```
cp .env.example .env.local      # fill in the three values
npm install
npm run dev
```
Open http://localhost:3000, sign up, create a project, open its Settings, load sample data, click through every sidebar page, then create a second project and confirm it is empty.

## 5. Verify isolation on your project (do not skip)
```
npm run verify:supabase            # prints the plan
npm run verify:supabase -- --run   # runs it
```
It creates two temporary users, tries to read and modify each other's data through the real API, then deletes everything. Every line must say PASS and the last line must say "Row isolation verified". If anything fails, stop and fix before real data goes in.

## 6. Put the code on GitHub
```
git init && git add -A && git status        # confirm .env.local is NOT listed
git commit -m "DAHAB dashboard" && git branch -M main
git remote add origin https://github.com/YOU/dahab.git && git push -u origin main
```
Use a **private** repository.

## 7. Deploy on Vercel
1. vercel.com → Add New → Project → import the repository. Framework: Next.js (auto-detected). Build command and output settings: leave defaults.
2. Environment Variables (Production): add only
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
3. Deploy. When it finishes, open the URL.
4. Back in Supabase → URL Configuration: set Site URL to the Vercel URL and add `https://YOUR-APP.vercel.app/auth/callback` to Redirect URLs.
5. Visit `/signup`, create your account, confirm the email, log in.

## 8. Protect previews and staging
Vercel creates a public URL for every branch/PR preview. Either turn on **Vercel Authentication** for preview deployments (Project → Settings → Deployment Protection), or give Preview environments the *test* Supabase project's variables, never the production ones.

## 9. After deployment: run the acceptance checklist
Work through `docs/TESTING.md` (manual section) on the live URL, including a phone-sized window, and `docs/SECURITY-CHECKLIST.md`.

## 10. Updating and backups
- Code changes: `git push`; Vercel redeploys.
- Database changes: add a new numbered file in `supabase/migrations/`, run it in the SQL editor, then `npm run db:bundle`.
- Backups: check what your Supabase plan includes (daily backups / point-in-time recovery may need a paid plan). Regardless, export CSVs from the app regularly (Products, Orders, Ad Performance, Dashboard).

## Troubleshooting
| Symptom | Likely cause and fix |
|---|---|
| Page shows "Configuration error: NEXT_PUBLIC_SUPABASE_URL…" | Env vars missing in Vercel. Add them, then **redeploy**: `NEXT_PUBLIC_*` values are fixed at build time, so changing them needs a new build |
| Redirected to /login in a loop after signing in | Site URL / redirect URL not configured, or cookies blocked. Check URL Configuration |
| Reset or confirmation link goes to /login | The link was opened in a different browser or device than the one that requested it (PKCE). Request a new link and open it in the same browser. An email confirmation may still have succeeded: try logging in |
| No emails arrive | Built-in sender is rate-limited. Configure custom SMTP, check spam |
| "new row violates row-level security policy" | Normal when writing someone else's data. If it happens on your own data, you are probably not logged in (session expired) |
| "permission denied for function" | Migrations 0003/0005/0006/0007 not run, or run out of order |
| "Project limit reached for your plan" | Free plan allows 5 projects. Raise it by editing the `plan_limits` table or setting `profiles.plan` as an administrator in the SQL editor |
| Project logo does not upload or show | Check Storage has the private `project-logos` bucket and the four `project logos:` policies (created by 0007). Logos must be PNG/JPEG/WebP under 1 MB |
| A project page returns 404 | The project does not exist or belongs to another account (by design) |
| Totals look too small on a large account | Should not happen (lists page past 1,000 rows); if it does, report it |
| Numbers differ from Meta Ads Manager | Expected: attribution windows, reporting delay, attribution ≠ collected revenue |
| Build fails on Vercel with type errors | Run `npm run build` locally first and fix |

## Integrations setup (WooCommerce) — required for the Integrations page

1. Run migrations **0007**, **0008**, **0009**, **0010** then **0011** (Meta Ads) in the Supabase SQL editor (or re-run `supabase/all-in-one.sql` on a fresh project). Without 0007 you get "Could not find the table public.projects".
2. Generate an encryption key: `openssl rand -base64 32`. Set these as **server-only** environment variables on Vercel (never prefix with `NEXT_PUBLIC_`):
   - `SUPABASE_SERVICE_ROLE_KEY` — needed in this release: imports and credential storage run on the server. Never commit it or expose it to the browser.
   - `INTEGRATION_ENCRYPTION_KEY` — the key above. To rotate, move the old value to `INTEGRATION_ENCRYPTION_KEY_PREVIOUS` and set a new one.
   - `CRON_SECRET` — optional; enables the daily scheduled sync (`vercel.json`).
3. In WooCommerce: Settings → Advanced → REST API → add a key with **Read** permission. The store must use HTTPS. Paste the store URL, consumer key and secret on the Integrations page.
4. A project's currency is locked once it has integrations, and syncing is blocked if the store currency differs (amounts are never converted).

**"42501 permission denied for table projects"** — migration 0009 grants the server's `service_role` access to the app's tables (some Supabase projects don't do this automatically). Run `supabase/migrations/0009_service_role_grants.sql` once in the SQL editor, then retry. It is safe to run again.

## Global store costs, targets and the budget planner (migration 0010)

Run `supabase/migrations/0010_global_costs.sql` once (it is additive: no existing row is changed, and nothing applies until you switch a cost on).
Until it is run, the app keeps working as before, Project settings shows a notice, and the dashboard planner treats global costs as off.

- **Project settings → Global Store Cost Settings:** packaging, COD / payment collection, expected return provision, plus your own extra costs. Each can be a fixed amount, a percentage, or both. The fixed part is charged once per order (default) or per item.
- **Unit Economics → "Store-wide costs for this product":** use the global default, give the product its own value, or exclude the cost. "Use global default" stores nothing on the product.
- **History:** costs are written onto an imported order when it is first imported or when its status changes. Changing a global setting later does not rewrite orders already imported. A cost you edit by hand on an order always wins.
- **Dashboard:** store-level profitability from actual orders, the Advertising Budget Planner (by product and by campaign) and rule-based Opportunities.

## Meta Ads setup (migration 0011)

Andaza reads **daily campaign results** from your Meta ad account (spend, impressions, reach, link clicks, landing page views, add to cart, checkout, purchases and purchase value) and stores them as Meta-attributed ad performance, so profitability, break-even and budget planning use real spend. It requests only the read-only `ads_read` permission and never changes anything in your ad account.

**One-time setup by the site administrator**

1. Run `supabase/migrations/0011_meta_ads.sql` in the Supabase SQL editor (safe on a live database; it only adds columns, tables and functions, and existing campaigns and results stay manual).
2. Go to **developers.facebook.com → My Apps → Create app**. Choose the "Other" / "Business" use case and the **Business** app type. Add the **Facebook Login for Business** (or Facebook Login) product.
3. In the app's **Facebook Login → Settings**, add this under *Valid OAuth Redirect URIs*, using your real address:
   `https://YOUR-APP-ADDRESS/api/integrations/meta/callback`
   (Add one entry per address you use, for example your production domain. Preview deployments have different addresses, so test the Meta connection on production, or set `META_REDIRECT_URI`.)
4. Copy **App ID** and **App Secret** (App settings → Basic) into Vercel **Production** environment variables, server-only, then **redeploy**:
   - `META_APP_ID`
   - `META_APP_SECRET` — never prefix with `NEXT_PUBLIC_`, never commit it.
   - Optional: `META_GRAPH_VERSION` (default `v23.0`; change it when Meta retires that version) and `META_REDIRECT_URI` (only if the automatic address is wrong).
5. **Development mode vs live.** While the app is in *development mode*, only people who have a role on the app (Administrators, Developers, Testers: add them under App roles) can sign in, which is enough for your own ad account. Making the app *live* for other people requires Meta App Review for the `ads_read` permission (Advanced Access) and Business Verification. This is a Meta requirement, not something Andaza can skip.

**Using it:** Project, Integrations, **Connect Meta Ads**, sign in with Facebook, approve ad account access, choose the ad account (an account in another currency needs a conversion rate that you enter), Connect and import. Then open **Campaigns** and link each imported campaign to the product it promotes, so that spend flows into that product's profitability and the budget planner.

**How the data behaves**

- Results are read per campaign per day, in the ad account's time zone. The first sync reads 90 days (changeable under Settings); every later sync re-reads the last 28 days because Meta restates recent days (late conversions, attribution). Everything is idempotent: syncing twice never duplicates.
- Meta's own attribution is what you see (Meta's attribution window), kept separate from the revenue collected on your store, exactly like manually entered ad results.
- A conversion Meta reports under several names (for example `omni_purchase` and `purchase`) is counted once, never added together.
- Imported campaigns and their daily figures are read-only (Meta is the source of truth). You can link a campaign to a product, set your own winner rules, and enter refunds, cancellations and RTO counts that Meta cannot know; syncs never overwrite those. A figure you typed yourself for the same campaign and day is never replaced by a sync.
- **Ad account in another currency** (for example a USD account paid by a Payoneer card, with a PKR store): you enter one conversion rate, "1 USD = how many PKR", when you connect (and can change it under Settings). Spend and Meta-reported purchase value are multiplied by that rate when imported; counts are not. Changing the rate re-reads the whole history window on the next sync so old and new days use the same rate. Andaza never guesses a rate. Use the rate you really pay (Payoneer rate plus fees) for the most accurate profit. The rate is a single fixed number, not a per-day or per-month history.
- Campaign daily budgets are not imported (Meta reports budgets in each currency's smallest unit, and a wrong figure is worse than none). Ad-set and ad-level results are not imported yet.
- Meta sign-ins last about 60 days and cannot be refreshed silently. Andaza warns you a week ahead and the card shows **Reconnect with Meta**. Disconnecting deletes the stored sign-in and keeps everything imported; you can also remove the app under Facebook → Settings → Business Integrations.
- The access token is encrypted (AES-256-GCM) before it is stored, is only ever read on the server, travels in a request header (never a URL), and every Meta request carries an `appsecret_proof`.

## AI Advisor (Replicate, GPT-5.6 Luna)

No database migration. Add to **Vercel → Settings → Environment Variables** (Production), then redeploy:

| Name | Value |
|---|---|
| `REPLICATE_API_TOKEN` | your key from replicate.com/account/api-tokens (server-only; never prefix with `NEXT_PUBLIC_`) |
| `AI_MODEL` | optional; defaults to `openai/gpt-5.6-luna` |

Replicate needs billing credit on the account. How it behaves:
- The page is **AI Advisor** in each project's menu: four one-click reviews (performance, products, ad spend, daily budgets), a period switch (7/30/90 days) and a question box.
- The model only receives a summary of figures Andaza already calculated (totals, products, campaigns, the app's own opportunities and a list of data gaps). It never receives customer names, phone numbers, addresses, order references or credentials, and it cannot change any data.
- Each user is limited to 20 requests per hour (cost control). A request is cut off after about 52 seconds and the prediction is cancelled.
- The model's input field names are read from Replicate at runtime (cached 1 hour), so reasoning/verbosity settings are only sent when the model supports them.

## Customers / CRM, Phase 1 (migration 0012)

1. Run `supabase/migrations/0012_customers.sql` in the Supabase SQL editor (after 0001-0011). It only adds tables, one nullable `orders.customer_id` column, policies and functions. Existing data is untouched.
2. Deploy the code (Production redeploy).
3. **Integrations → your WooCommerce store → Full re-sync.** Orders imported before this release have no buyer details, so one full re-read is needed. From then on every sync links orders to customers automatically.
4. Open **Customers** in the project menu.

How people are recognised (per store, never across stores): a WooCommerce account id first, then the billing email (case-insensitive), then the phone number. A phone match is ignored when that customer already has a *different* email, so a shared phone never merges two people. Nothing is ever merged by name. Imported customers start with marketing consent **Not asked**; only the owner can change it, every change is logged, and promotions are only ever allowed for **Subscribed**.

Not in this release (planned in `docs/CRM_PLAN.md`): segments, the dashboard Customer Intelligence section, website tracking, email, WhatsApp, automations and attribution.

## Customers / CRM, Phase 2 (migration 0013)

1. Run `supabase/migrations/0013_segments.sql` in the Supabase SQL editor (after 0012). It only adds the `customer_segments` table. Existing data is untouched.
2. Redeploy to Production. **Customers → Segments** lists the default segments (new, first-time, returning, VIP, high-value, at-risk, inactive, lost, refunds) and lets you build custom AND/OR segments. Segments are computed live from your orders, so they always stay current.
3. The dashboard has a **Customer intelligence** section. It stays empty until orders are linked to customers (migration 0012 plus a **Full re-sync**).
4. Definitions: lifetime value is observed net revenue per customer to date (not a forecast). CAC is estimated: ad spend in the period divided by new customers. Abandoned-cart segments, acquisition-channel revenue and campaign revenue need Phases 3-5 and are shown as unavailable.

## Website tracking and customer journey, Phase 3 (migration 0014)

1. Run `supabase/migrations/0014_tracking.sql` in the Supabase SQL editor (after 0013). It only adds tables and functions. Existing data is untouched.
2. Redeploy to Production. No new environment variables are needed (it uses the existing service role key and `INTEGRATION_ENCRYPTION_KEY`).
3. Open **Customers, Website tracking** and press **Set up tracking** (your WooCommerce store must be connected first). Then:
   - **Script:** paste the shown `<script ... src=".../andaza.js" data-key="pk_...">` into the header of your WordPress site (for example with the WPCode plugin).
   - **Cookie banner:** by default nothing is recorded until the visitor accepts. Call `Andaza.consent(true)` when they accept statistics cookies (sites using the WP Consent API work automatically). `Andaza.consent(false)` stops tracking and removes the cookie. Visitors who send Do Not Track or Global Privacy Control are never tracked.
   - **Webhooks:** in WooCommerce, Settings, Advanced, Webhooks, add two webhooks (topics **Order created** and **Order updated**, status Active) with the delivery URL and secret shown on the page. The secret is shown once; use **Create a new secret** if you lose it.
4. Orders now arrive in real time (signed webhooks) in addition to the scheduled sync, which stays as the safety net.

How it behaves:
- Browser events are claims from a public script. The server accepts them only from your own website, validates every field, strips query strings, rate limits, and de-duplicates by event id. They never affect revenue or profit.
- Orders, payments and refunds come only from signed webhooks (HMAC-SHA256 checked in constant time) and the normal sync. Repeated deliveries change nothing.
- A visitor is linked to a customer only when the order key on the thank-you page matches the one in the signed order webhook. A visitor already linked to someone is never moved. Nothing is claimed across devices.
- Acquisition channel = source of the first tracked visit, and is set only for customers who had not bought before that visit.
- Retention: events older than the chosen period (default 1 year) are removed by the daily cron run.
- Abandoned-cart segment: customers who started checkout in the last 30 days and have not bought since. Anonymous visitors who never bought are not identifiable, so they are not in any list.

Fixed in this release: the scheduled sync route (`/api/cron/sync`) and the new public routes are now reachable without a login cookie (the login redirect used to catch them). Check that the Vercel Cron entry and `CRON_SECRET` are set as described above.

## Email, Phase 4 (migration 0015)

1. Run `supabase/migrations/0015_email.sql` in the Supabase SQL editor (after 0012-0014). It only adds tables and functions.
2. In Vercel set `APP_URL` (for example `https://www.andaza.online`) for **Production**, then redeploy to Production. It is used for unsubscribe links and webhook URLs.
3. In Resend: verify your sending domain and create an API key. In Andaza open **Email, Email settings**: enter the key, sender name and address (on the verified domain), reply-to, and your **postal address** (required in the footer of promotional emails). Andaza checks the key and domain before it says Connected.
4. In Resend, Webhooks: add the URL shown in Email settings, subscribe to delivered, bounced, complained, opened and clicked, then paste the signing secret (starts with `whsec_`) into Andaza. Without it, delivery, bounce and open numbers stay empty.
5. **Email, Templates**: add the starter templates, then turn on the order emails you want (received, processing, completed, cancelled, refunded, shipped). Order emails are sent from the signed WooCommerce order webhooks set up in Phase 3, only for order changes in the last 48 hours, and each order event is emailed once.
6. **Scheduled campaigns:** Vercel's free plan runs crons once a day. For on-time sends and retries, call `GET /api/cron/email` every 5 minutes with header `Authorization: Bearer <CRON_SECRET>` from a free scheduler such as cron-job.org.

Rules enforced in the database at send time:
- Promotional email goes only to customers whose email consent is **Subscribed**. Unknown consent is never emailed, and order-email permission is not marketing consent.
- A customer who unsubscribes (link in every promotional email, plus one-click List-Unsubscribe) or complains has marketing consent withdrawn. Hard bounces and complaints suppress the address for all email.
- Consent is re-checked when each email is claimed, so someone who withdraws mid-campaign is skipped.
- Each send has a stable key, so retries and repeated webhooks cannot send twice.

Limits: welcome, abandoned-cart and birthday emails are templates for manual campaigns; automatic sending comes with Phase 6. There is no birthday data yet. Open counts are approximate (mail apps preload images).

## WhatsApp, Phase 5 (migration 0016)

1. Run `supabase/migrations/0016_whatsapp.sql` in the Supabase SQL editor (after 0012-0015). It only adds tables and functions. No new environment variables are needed (it uses `INTEGRATION_ENCRYPTION_KEY`, the service role key and `APP_URL` from earlier phases). Redeploy to Production.
2. In Meta (developers.facebook.com and Business settings): create a WhatsApp Business Account and register your number. Create a **permanent** access token from a System User with the `whatsapp_business_management` and `whatsapp_business_messaging` permissions (the temporary token expires in 24 hours). Note the **WhatsApp Business Account ID**, the **Phone Number ID** and the app's **App Secret**.
3. In Andaza open **WhatsApp, WhatsApp settings**, enter the three IDs/secrets and press **Save and check**. Andaza verifies the token against Meta before it says Connected. Token and App Secret are encrypted on the server and never shown again.
4. Webhook (needed for delivery status, read receipts, customer replies, STOP requests and template approvals): in the Meta app, WhatsApp, Configuration, Edit webhook. Paste the callback URL and the verify token shown in Andaza (the token is shown once; create a new one any time), then subscribe to **messages** and **message_template_status_update**. Every webhook call is checked against the App Secret signature.
5. **WhatsApp, WA templates**: press **Sync templates**. Templates are written and approved in Meta's WhatsApp Manager; Andaza copies their text and status and sends only approved ones. Supported: text templates with numbered variables ({{1}}, {{2}}) and plain buttons. Templates with media headers, header or button variables, named variables, carousels or one-time codes are listed but cannot be sent from Andaza yet.
6. On the same page choose which approved template is sent for each order event (received, processing, completed, cancelled, refund, shipping) and what fills each variable, then switch it on. Order messages use the Phase 3 WooCommerce order webhooks, only for changes in the last 48 hours, once per event.
7. Tick "My checkout asks customers to agree to receive WhatsApp updates about their order" in WhatsApp settings **only if that is true**. Without it, order updates go only to customers marked Subscribed.
8. Campaigns: **WhatsApp, Campaigns**. Pick an approved template, fill the variables, choose a segment, send or schedule. The same scheduled job as email (`/api/cron/email`, see the Email section) starts scheduled WhatsApp campaigns and retries queued messages.

Rules enforced in the database at send time:
- Campaigns go only to customers whose WhatsApp consent is **Subscribed** and who have a phone number. Order-update permission is never marketing consent.
- A customer who replies STOP (or UNSUBSCRIBE, CANCEL, END, QUIT, OPT OUT), or whose message fails with Meta error 131050 (opted out of marketing), is switched to Unsubscribed and receives nothing further, including order updates. An incoming message never grants consent.
- Templates must be Approved at the moment of sending. A template that was paused or rejected after queuing is skipped.
- Free-text replies (Conversations page and customer profile) are allowed only within 24 hours of the customer's last message.
- Each message has a fixed key, so webhook retries cannot send twice. WhatsApp has no idempotency key, so a send that timed out or was interrupted is marked failed and is **not** repeated (it may have been delivered).

Limits: only Meta's official Cloud API is implemented (the adapter interface allows another provider later, but none is built). Abandoned-cart and other automatic messages need Phase 6. Incoming media (photos, voice) is shown as a label, not downloaded. Revenue attribution for campaigns comes in Phase 7.

## Automations, Phase 6 (migration 0017)

1. Run `supabase/migrations/0017_automations.sql` in the Supabase SQL editor (after 0012-0016). It only adds tables and functions. No new environment variables. Redeploy to Production.
2. The same external scheduler that calls `/api/cron/email` every 5 minutes (header `Authorization: Bearer <CRON_SECRET>`) now also runs automations, then email, then WhatsApp. Without it, waits do not finish on time (Vercel free plan only allows daily crons).
3. Open Automations, pick a ready-made one, link its email or WhatsApp templates, and switch it on. Switching on needs: the channel connected, a postal address for marketing email, approved WhatsApp templates, and website tracking for abandoned-cart.
4. Behaviour to know: only events after switch-on start runs (customers created before, and people already in a segment, are recorded as "existing member" and never messaged); marketing messages still need customer consent, checked again at send time; order automations can duplicate the order messages from Email and WhatsApp templates (a warning is shown); the frequency cap is per automation and customer; failed runs retry 3 times, then show a Retry button.
5. Limits: abandoned-cart works only for customers Andaza can identify; the birthday starter is unavailable until birthdays are collected; attribution of sales to automations comes in Phase 7.

## Campaign attribution, Phase 7 (migration 0018)

1. Run `supabase/migrations/0018_attribution.sql` in the Supabase SQL editor (after 0012-0017). It adds one table and two functions. No new environment variables. Redeploy to Production.
2. From now on, links in campaign emails and automation messages that point to your own website get `utm_source=andaza`, `utm_medium` and a `utm_campaign` that identifies the campaign. Website tracking (Customers, Website tracking) must be installed on the store so the visit is recorded. Your own UTM tags on a link are never overwritten, and unsubscribe links are never tagged.
3. Andaza then gives each recent order at most one source: **attributed** (a tracked click on a campaign link by the same customer in the 7 days before the order, latest click wins) or **influenced** (a promotional message delivered in the 3 days before, no tracked click). Influenced orders are shown apart and are not added to attributed revenue. The check runs when an order arrives and every time the `/api/cron/email` scheduler runs.
4. See Campaign analytics in the menu (filters: dates, channel, type, segment). The dashboard's Customer intelligence section now shows email and WhatsApp campaign revenue.
5. Limits: only clicks Andaza could see count (tracking installed, visitor allowed it, buyer recognised from a verified order). WhatsApp only carries a trackable link if the template variable you fill in is a link to your store (for example the cart link); template buttons are not tagged. Orders imported from history are never attributed. Ad revenue stays in the Meta figures and is not mixed in.

## Order confirmation for cash on delivery, Phase 8 (migration 0019)

Every new store order that is still open and not paid online gets one WhatsApp message with two buttons, Confirm and Not confirmed. The customer's tap moves the order in Andaza and, if you switch it on, in WooCommerce too.

1. Run `supabase/migrations/0019_order_confirmation.sql` in the Supabase SQL editor (after 0012-0018). No new environment variables. Redeploy to Production and keep the 5-minute cron pinger on `/api/cron/email` (it also marks unanswered orders and retries failed store updates).
2. In WhatsApp Manager create a **Utility** template with two **quick-reply** buttons, for example: `Hi {{1}}, please confirm your order {{2}} ({{3}}).` with buttons `Confirm` and `Not confirmed`. When Meta approves it, press Sync templates in WA templates.
3. In WhatsApp settings tick the attestation that customers agreed to receive order updates on WhatsApp (add a line at checkout). Order messages are not sent without it.
4. For store write-back, create a WooCommerce REST key with **Read/Write** permission (WooCommerce, Settings, Advanced, REST API) and reconnect the store in Integrations. Then open Order confirmation, switch on "Also change the order status in WooCommerce" and press Test store write access.
5. Open Order confirmation, choose the template, fill its variables (`{{customer_name}}`, `{{order_id}}`, `{{order_total}}`), pick which button confirms and which declines, and set the statuses. Pakistani cash on delivery orders usually arrive as `processing`; if you would rather they wait as `on-hold`, set the WooCommerce COD gateway to create on-hold orders and ask on `on-hold`, with "Confirmed order becomes" set to `processing`.

What it does not do: WhatsApp does not tell us in advance whether a number has WhatsApp. The first send tells us, and a number without WhatsApp shows as "Not delivered" so you can phone the customer. Typed replies are never read as an answer. A tap on an order that has already shipped or been cancelled changes nothing. Orders older than 48 hours (for example from a sync) are not asked.

## Spin and win reminders, Phase 9 (migration 0020)

Visitors who win on the Dahab Spin & Win wheel and do not order get one WhatsApp reminder with their prize (the promo code, or the free-gift offer) after a delay you choose.

1. Run `supabase/migrations/0020_spin_wheel.sql` in the Supabase SQL editor (after 0012-0019), then run `notify pgrst, 'reload schema';`. Redeploy to Production. Keep the 5-minute cron pinger on `/api/cron/email`; it sends the reminders.
2. In WordPress, replace the plugin with `dahab-spin-win` 1.4.0 (deactivate, delete, upload the new zip, activate; your prizes and settings are kept).
3. In Andaza open **Spin and win**, press **Create the secret**, and copy the secret (shown once) and the address.
4. In WordPress open DAHAB, Settings, **Andaza**. Paste the address and the secret, tick the box, save, then press **Send a test message**. It should say Andaza accepted it.
5. In WhatsApp Manager create a **Marketing** template, for example `Aslamualukum {{1}}, aap ka {{2}} abhi tak intezar kar raha hai. Code {{3}} {{4}} tak istemal karein.` Submit it, then press Sync templates in Andaza. For "buy 2 get 1 free" prizes you can make a second template that does not mention a code.
6. Back on the Spin and win page choose the template, fill the variables (`{{customer_name}}`, `{{prize}}`, `{{coupon_code}}`, `{{expires}}`, `{{shop_url}}`, `{{store_name}}`), set the delay (120 minutes = 2 hours), tick the consent box only if your popup really says visitors will get WhatsApp messages about their offer, switch it on, and save.

How it behaves: the plugin sends each win to Andaza as a signed message (HMAC-SHA256, valid for 10 minutes, retried by the plugin if Andaza is down). The winner becomes a customer of the store, matched by phone number, so a later order is linked to the same person. When the delay is over Andaza checks again: if they have ordered, or the prize has expired, or they opted out, nothing is sent. Otherwise one reminder is queued through the normal WhatsApp queue. A reminder is a promotion, so it is sent only to numbers with WhatsApp marketing consent (given by the popup, if you ticked the consent box) and never to someone who has opted out.

Limits: Andaza cannot see whether the coupon itself was used, only whether the person placed any order after winning. WhatsApp reminders cost the Marketing rate per message. The plugin keeps its own secret in the WordPress options table.

### Reset, customer profile and AI (migration 0021)

1. Run `supabase/migrations/0021_spin_reset.sql` in the SQL editor, then `notify pgrst, 'reload schema';`. It only adds two columns and one function.
2. **Reset**: on Spin and win, a win that was reminded, not sent, failed or expired has a Reset button. It puts the win back to waiting and sends the reminder again (optionally with a new code or expiry). A win that led to an order cannot be reset; each win can be reset 3 times. Andaza cannot create coupons in WooCommerce: if you made a new coupon there, type its code into the Reset box.
3. **Customer profile**: a Spin and win card lists the prizes a customer won, their code, expiry, reminder and whether they ordered after. It appears only when the customer has wins.
4. Also run `supabase/migrations/0022_spin_record_always.sql`: prizes won while reminders are off are now listed as "Not sent" instead of being dropped.
5. **AI tools** (Spin and win, AI tools): "Review my wheel" explains the wheel's figures (computed in code, not by the AI) and "Write my reminder template" drafts a Marketing template that follows WhatsApp rules. Both need `REPLICATE_API_TOKEN` (the same as the AI Advisor) and share its 20 requests per hour limit.

## Orders the webhook missed

If WooCommerce fails to deliver an order webhook (for example it was switched off after repeated errors), the next sync still imports the order. When a sync finds an order that is new to Andaza and was placed in the last 48 hours, it now runs the same steps as a live order: order emails, WhatsApp messages, automations, Spin and win bookkeeping and the cash-on-delivery confirmation question. Every message carries a key per order, so nothing is sent twice. The very first sync after connecting a store never does this, and at most 10 orders are processed per sync. Keep the scheduled sync on (the cron secret set) and use a short "Sync every" interval as the safety net. This needs `APP_URL` set on the server.


## AI replies in WhatsApp conversations

In **WhatsApp, Conversations**, a customer chat shows a **Reply with AI (Roman Urdu)** box while the 24-hour reply window is open. Pick what the reply should do (order status, confirm details, ask address, sorry for delay, thanks, price, returns), optionally add your own words and a tone, then press **Suggest replies** for three drafts, or write a few words yourself and press **Polish my text**. Press **Use this reply**, edit, then **Send reply**. The AI never sends anything by itself.

- It sees only this chat and the customer's last three orders (status, payment, total, items). It is told never to invent order status, dates, prices or refund promises, never to include links or ask for OTPs, and to say "the team will check" when a fact is missing.
- Needs `REPLICATE_API_TOKEN` (same as the AI Advisor). Limit: 60 reply drafts per hour per user, counted separately from the AI Advisor's 20.
- No database change and no migration.

## Thank-you wording and tracking messages (migration 0023)

Run `supabase/migrations/0023_confirmation_messages.sql` once (additive; the app keeps working without it, but saving the new settings needs it), then `notify pgrst, 'reload schema';` and redeploy.

**Wording.** Under Order confirmation, Settings, "Messages after the customer answers", you can write your own reply for Confirm and for Not confirmed. Empty boxes use the standard Roman Urdu wording. Placeholders: `{name}`, `{order_id}`, `{courier}`, `{tracking_id}`, `{delivery_date}`, `{store}`. A placeholder Andaza does not know is refused when saving.

**Tracking.** A confirmed order shows **Send tracking** while the customer's 24-hour window is open (it opens when they tap Confirm or write to you). Choose the courier, type the tracking ID the courier gave you and the estimated delivery date (pre-filled from "Usual delivery time"), check the message, and send. It goes as a free message inside the window; the same tracking ID is never sent twice, and the row then shows what was sent. If the window has closed, the row says so: WhatsApp then allows only an approved template (create a Utility template with the tracking ID and date as variables in WhatsApp Manager if you often ship after 24 hours), or send it by SMS or a call.

**Costs.** The confirmation question is the paid template message. The customer's tap opens the window; the thank-you and the tracking message inside it are free.

## Spin and win: reminders exactly on time, and one-day prizes

**Why reminders came at one fixed time.** Vercel's free plan runs a scheduled job only once a day, so a reminder due at 8:40 PM waited for the next daily run. Two things now make it exact:

1. **Plugin 1.5.0 (automatic).** When a prize is won, Andaza answers with the moment the reminder is due and the plugin calls Andaza back at that moment, so the reminder goes out within seconds of the delay you chose (default 2 hours, **Spin and win, Settings, Remind after**). WordPress runs that callback on the next visit to the shop, so a quiet night can delay it a little.
2. **Optional safety net (guaranteed).** `GET /api/cron/spin` (header `Authorization: Bearer <CRON_SECRET>`) sends only the due Spin reminders and is cheap enough to call every minute. Either paste `supabase/optional/spin-reminders-every-minute.sql` into the Supabase SQL editor (after putting your CRON_SECRET in it), or add a 1-minute job for that address in cron-job.org.

**One-day prizes.** Plugin 1.5.0 sets prizes to expire 24 hours after the win, to the minute (the WooCommerce coupon gets that exact time). Prizes still on the old 48-hour default are switched once on update; change any prize under **DAHAB, Prizes, Expiry (hours)**. The reminder text can show the exact end time: use `{{expires}}`, which now prints for example `9 Dec, 6:40 PM`.

**Check your template variables.** In Spin and win settings the preview shows the message as the customer sees it. If a variable shows the wrong thing (for example the code where the end time should be), press **Use the suggested values** or pick the right value for each `{{n}}`.
