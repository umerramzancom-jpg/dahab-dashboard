import 'server-only';
import { queueOrderEmails } from '@/lib/email/service';
import { queueOrderWhatsapp } from '@/lib/whatsapp/service';
import { whatsappDeps } from './whatsapp';
import { emailDeps } from './email';
import { attributeAfterOrder } from './attribution';
import { startOrderConfirmation } from './confirmation';
import { spinAfterOrder } from './spin';
import { queueOrderAutomations } from './automation';

/** Everything that should happen when an order reaches Andaza. Used by the WooCommerce webhook and, for orders the webhook missed, by the sync.
 *  Every step is safe to repeat (messages carry a key per order), and one failing step never stops the others. */
export async function runOrderHooks(origin: string, projectId: string, order: Record<string, unknown>, currency: string): Promise<void> {
  const step = async (name: string, f: () => Promise<unknown>) => { try { await f(); } catch (e) { console.error(`[order] ${name} failed:`, (e as Error).message); } };
  await step('emails', () => queueOrderEmails(emailDeps(origin), projectId, order, currency));
  await step('whatsapp', () => queueOrderWhatsapp(whatsappDeps(origin), projectId, order, currency));
  await step('automations', () => queueOrderAutomations(origin, projectId, order, currency));
  await step('attribution', () => attributeAfterOrder(projectId));
  await step('spin', () => spinAfterOrder(projectId, String((order as { id?: unknown }).id ?? '')));
  await step('confirmation', () => startOrderConfirmation(origin, projectId, order, currency));
}
