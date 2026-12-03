import { createClient } from '@/lib/supabase/server';

export interface SetupStep { key: string; title: string; hint: string; done: boolean; slug: string; action: string }
/** What the owner still has to do to get orders flowing and customers messaged. Every lookup is tolerant: a missing table just leaves its step open. */
export async function loadSetup(projectId: string): Promise<SetupStep[]> {
  const s = await createClient();
  const q = async <T,>(f: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> => { try { const r = await f; return r.error ? null : r.data; } catch { return null; } };
  const [store, email, wa, waTpl, orderMail, conf] = await Promise.all([
    q(s.from('integrations').select('id').eq('project_id', projectId).eq('provider', 'woocommerce').eq('status', 'connected').limit(1)),
    q(s.from('email_connections').select('status').eq('project_id', projectId).maybeSingle()),
    q(s.from('whatsapp_connections').select('status,tx_optin_confirmed').eq('project_id', projectId).maybeSingle()),
    q(s.from('whatsapp_templates').select('id').eq('project_id', projectId).eq('status', 'APPROVED').eq('supported', true).limit(1)),
    q(s.from('email_templates').select('id').eq('project_id', projectId).eq('event', 'order_received').eq('enabled', true).limit(1)),
    q(s.from('confirmation_settings').select('enabled').eq('project_id', projectId).maybeSingle())]);
  const w = wa as { status: string; tx_optin_confirmed: boolean } | null;
  const has = (x: unknown) => Array.isArray(x) && x.length > 0;
  return [
    { key: 'store', title: 'Connect your store', hint: 'Orders and products come from WooCommerce.', done: has(store), slug: 'integrations', action: 'Open Integrations' },
    { key: 'email', title: 'Connect email', hint: 'Needed to email customers when an order arrives.', done: (email as { status: string } | null)?.status === 'connected', slug: 'email/settings', action: 'Open Email settings' },
    { key: 'order_mail', title: 'Turn on the “Order received” email', hint: 'Sends every new customer an email the moment the order arrives.', done: has(orderMail), slug: 'email/templates', action: 'Open Email templates' },
    { key: 'wa', title: 'Connect WhatsApp', hint: 'Add your Meta access token and phone number.', done: w?.status === 'connected', slug: 'whatsapp/settings', action: 'Open WhatsApp settings' },
    { key: 'optin', title: 'Confirm customers agreed to order messages', hint: 'Required before Andaza sends any order message on WhatsApp.', done: !!w?.tx_optin_confirmed, slug: 'whatsapp/settings', action: 'Open WhatsApp settings' },
    { key: 'wa_tpl', title: 'Sync an approved WhatsApp template', hint: 'Create the template in WhatsApp Manager, wait for approval, then press Sync templates.', done: has(waTpl), slug: 'whatsapp/templates', action: 'Open WA templates' },
    { key: 'confirm', title: 'Switch on order confirmation', hint: 'Cash on delivery orders get Confirm / Not confirmed buttons on WhatsApp.', done: (conf as { enabled: boolean } | null)?.enabled === true, slug: 'order-confirmation', action: 'Open Order confirmation' },
  ];
}
