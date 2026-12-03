import { createClient } from '@/lib/supabase/server';
import { pageAll } from '@/lib/load-campaigns';

export type Consent = 'unknown' | 'subscribed' | 'unsubscribed';
export interface CustomerRecord {
  id: string; integration_id: string | null; source: 'woocommerce' | 'manual' | 'import'; external_id: string | null; name: string | null; email: string | null; email_normalized: string | null;
  phone: string | null; phone_normalized: string | null; whatsapp_phone: string | null; billing: Record<string, string>; shipping: Record<string, string>; city: string | null; country: string | null;
  acquisition_source: string | null; utm: Record<string, string>; tags: string[]; notes: string | null;
  email_marketing_consent: Consent; email_consent_at: string | null; email_consent_source: string | null;
  whatsapp_marketing_consent: Consent; whatsapp_consent_at: string | null; whatsapp_consent_source: string | null;
  deleted_at: string | null; created_at: string;
}
export const CUSTOMER_COLS = 'id,integration_id,source,external_id,name,email,email_normalized,phone,phone_normalized,whatsapp_phone,billing,shipping,city,country,acquisition_source,utm,tags,notes,email_marketing_consent,email_consent_at,email_consent_source,whatsapp_marketing_consent,whatsapp_consent_at,whatsapp_consent_source,deleted_at,created_at';
/** True when the database has not had migration 0012 yet: the pages then explain what to do instead of failing. */
export const missingTable = (msg: string | null | undefined) => !!msg && /customers|schema cache|does not exist|42P01|PGRST205/i.test(msg);

export async function loadCustomers(projectId: string): Promise<{ customers: CustomerRecord[]; error: string | null; needsMigration: boolean }> {
  const supabase = await createClient();
  const r = await pageAll<CustomerRecord>((f, t) => supabase.from('customers').select(CUSTOMER_COLS).eq('project_id', projectId).order('created_at', { ascending: false }).order('id').range(f, t));
  if (r.error) return { customers: [], error: missingTable(r.error) ? null : r.error, needsMigration: missingTable(r.error) };
  return { customers: r.rows, error: null, needsMigration: false };
}
export async function loadCustomer(projectId: string, id: string): Promise<{ customer: CustomerRecord | null; consentLog: { channel: string; status: string; source: string | null; created_at: string }[] }> {
  const supabase = await createClient();
  const { data } = await supabase.from('customers').select(CUSTOMER_COLS).eq('project_id', projectId).eq('id', id).maybeSingle();
  if (!data) return { customer: null, consentLog: [] };
  const { data: log } = await supabase.from('consent_events').select('channel,status,source,created_at').eq('customer_id', id).order('created_at', { ascending: false }).limit(20);
  return { customer: data as CustomerRecord, consentLog: log ?? [] };
}
