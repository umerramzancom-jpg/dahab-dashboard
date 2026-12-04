# Andaza CRM: audit and implementation plan

Written before any CRM code, from reading the real codebase (migrations 0001-0011, the WooCommerce and Meta sync code, the dashboard and the shell).

## A. What already exists and is reused (not rebuilt)
| Need | Reused |
|---|---|
| Login, sessions | Supabase Auth, `middleware.ts`, `requireUser/loadProject` |
| Tenant model | `projects` (one per business). Every table carries `user_id` and `project_id`; RLS `user_id = auth.uid()`; triggers `enforce_project_owner`, `forbid_project_change`, `enforce_same_project` |
| Store connection | `integrations` (WooCommerce rows; several stores per project are allowed) with AES-256-GCM `integration_secrets` |
| Orders and costs | `orders`, `order_items` (cost snapshots), `order_costs`; the **profit engine** `src/lib/orders.ts` (`orderProfit`, `isSale`, `funnel`) and `dashboard.ts`. Customer revenue and profit use these functions unchanged |
| Background work | Vercel cron `/api/cron/sync` (+ `try_lock_integration`, `sync_runs`, resumable `sync_state`), `rate_limit_hit` |
| Server API pattern | `handle()` wrapper (same-origin, auth, size limit, safe errors); `src/lib/server/*` is `server-only` and scanned by `scripts/check-secrets.mjs` |
| UI | Shell/menu, `Card`, `Button` (with loading), `Field/Input/Notice`, `EmptyState`, `Skeleton`, toasts, `Result` |

## B. Existing things that must change (small, backward compatible)
1. `woo-client.ts` `ORDER_FIELDS`: also request `billing` and `shipping` (today only `customer_id` is read; the customer's identity is thrown away).
2. `woo-map.ts` `mapOrder`: also return a `customer` block (name, email, phone, address, city, country).
3. `sync-engine.ts`: after `sync_upsert_orders`, call the new `crm_link_orders` RPC with each page's customer blocks. The existing order and cost path is untouched; a CRM failure never fails an order import.
4. `orders`: one nullable column `customer_id`. Existing rows stay valid.
5. Shell menu: a "Customers" group. (Later phases add Marketing.)

## C. New (Phase 1)
- Tables: `customers`, `customer_identities`, `consent_events` (append-only audit of consent changes). Migration `0012_customers.sql`.
- RPC `crm_link_orders` (server only): identity resolution and order linking, atomic and idempotent.
- `src/lib/crm/*`: normalisation (email, Pakistani phone numbers), customer metrics (pure, reuses `orderProfit`), tests.
- Pages: Customers list (search, filter, sort, pagination, tags, CSV export) and the customer profile.

## D. Phases that depend on later work
| Phase | Needs | Status |
|---|---|---|
| 1 Customer database and profiles | WooCommerce keys already connected | **built in this change** |
| 2 Segments and Customer Intelligence on the dashboard | Phase 1 | next |
| 3 Tracking script and journey | public ingest endpoint, WooCommerce webhooks | done |
| 4 Email (Resend) | Resend API key, verified sender domain | done |
| 5 WhatsApp Cloud API | Meta WhatsApp Business account, approved templates | done |
| 6 Automations | queue/cron, Phases 4 and 5 | done |
| 7 Attribution and reporting | Phases 3 to 6 | done |

## E. Risks and how they are handled
- **Wrongly merging two people.** Never merged automatically by name. Email is the strongest key, then a Woo account id, then phone. A phone match is rejected if the other customer has a *different* email. An identity can belong to one customer only (unique index), so two customers are never silently combined.
- **Personal data.** Names, emails and phones are stored per project under the same RLS as orders. They are never sent to the AI Advisor (its summary is unchanged) and never exposed to the browser through the service role.
- **Existing orders have no customer details.** Orders imported before this change were stored without them. A *Full re-sync* on the Integrations page re-reads orders and fills customers in. Nothing is guessed from the old free-text `customer_ref`.
- **Consent.** Imported customers start as `unknown`, which means "do not send promotions". Consent can only become `subscribed` by an explicit, logged action.
- **Sync plus webhooks.** WooCommerce data arrives on the sync schedule, and in real time through signed order webhooks once tracking is set up (Phase 3).
- **Scale.** The list loads a project's customers and orders and computes in memory like the dashboard does. Fine to tens of thousands of orders; a server-side summary is the next step if a store outgrows it.
- **No destructive migration.** 0012 only adds tables, one nullable column, policies and functions.

## Status
- Phase 1 (customers, identity, consent): done.
- Phase 2 (segments, customer intelligence on the dashboard): done. Needs migration 0013.
- Phase 3 (tracking script, visitor linking, signed order webhooks, journey timeline, abandoned-cart segment, acquisition channel): done. Needs migration 0014.
- Phase 4 (email: Resend adapter, transactional order emails, templates, campaigns, consent-checked sending, webhooks, unsubscribe): done. Needs migration 0015. Welcome, abandoned-cart and birthday emails are templates for manual campaigns until Phase 6 automations.
- Phase 5 (WhatsApp Cloud API: provider adapter, template sync, order notifications, campaigns, conversations, message history): done. Needs migration 0016. Only the official Meta Cloud API is implemented; other providers need a new adapter. Abandoned-cart and other automatic messages come with Phase 6.
- Phase 6 (automations: 12 starter workflows, triggers, waits, conditions, email and WhatsApp steps, frequency caps, run history, retry): done. Needs migration 0017. Baseline rule: people already in a segment, or customers created before switch-on, are never messaged.
- Phase 7 (campaign attribution, Campaign analytics page, email and WhatsApp revenue on the dashboard): done. Needs migration 0018. All seven phases are complete.

## Phase 8, order confirmation (cash on delivery)
WhatsApp quick-reply confirmation with optional WooCommerce write-back. See docs/DEPLOYMENT.md, "Order confirmation for cash on delivery". Data: `confirmation_settings`, `order_confirmations` (migration 0019).

## Phase 9, spin and win reminders
Signed webhook from the wheel plugin, reminder after a delay unless the winner has ordered. Data: `spin_settings`, `spin_wins` (migration 0020). See docs/DEPLOYMENT.md.
