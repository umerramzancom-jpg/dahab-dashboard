import 'server-only';
import { runModel } from '@/lib/ai/replicate';
import { ServiceError } from '@/lib/integrations/service-errors';
import { buildReplyPrompt, parseReplyRequest, parseReplies, REPLY_SYSTEM, type ReplyMsg, type ReplyOrder } from '@/lib/whatsapp/ai';
import { gate, wrap } from './ai-gate';

const PHONE = /^\+[1-9][0-9]{7,14}$/;
/** Draft replies for one conversation. The owner's own project only; replies are drafts, never sent from here. */
export async function whatsappReplyDrafts(userId: string, body: Record<string, unknown>) {
  const projectId = String(body.projectId ?? ''), phone = String(body.phone ?? '');
  if (!PHONE.test(phone)) throw new ServiceError('invalid_input', 'Choose a conversation first.', 400);
  const { cfg, admin, name } = await gate(userId, projectId, { key: 'ai-reply', limit: 60 });
  const req = parseReplyRequest(body);
  if (req.mode === 'improve' && !req.draft) throw new ServiceError('invalid_input', 'Write a few words first, then ask the AI to polish them.', 400);
  const [{ data: msgs }, { data: proj }] = await Promise.all([
    admin.from('whatsapp_messages').select('direction,body,occurred_at,customer_id').eq('project_id', projectId).eq('phone', phone).in('status', ['sent', 'delivered', 'read', 'received']).order('occurred_at', { ascending: false }).limit(30),
    admin.from('projects').select('currency').eq('id', projectId).maybeSingle()]);
  const rows = (msgs ?? []) as { direction: 'in' | 'out'; body: string; occurred_at: string; customer_id: string | null }[];
  const customerId = rows.find((m) => m.customer_id)?.customer_id ?? null;
  let customerName = 'Customer'; const orders: ReplyOrder[] = [];
  if (customerId) {
    const [{ data: c }, { data: os }] = await Promise.all([
      admin.from('customers').select('name').eq('id', customerId).eq('project_id', projectId).maybeSingle(),
      admin.from('orders').select('id,order_ref,order_date,status,payment_status,discount,shipping_charged').eq('project_id', projectId).eq('customer_id', customerId).order('order_date', { ascending: false }).limit(3)]);
    customerName = String((c as { name?: string } | null)?.name ?? 'Customer');
    const list = (os ?? []) as { id: string; order_ref: string; order_date: string; status: string; payment_status: string; discount: number; shipping_charged: number }[];
    if (list.length) {
      const { data: its } = await admin.from('order_items').select('order_id,product_name,quantity,unit_price').in('order_id', list.map((o) => o.id));
      const items = (its ?? []) as { order_id: string; product_name: string; quantity: number; unit_price: number }[];
      for (const o of list) {
        const mine = items.filter((i) => i.order_id === o.id);
        const total = Math.max(0, mine.reduce((s, i) => s + Number(i.quantity) * Number(i.unit_price), 0) + Number(o.shipping_charged) - Number(o.discount));
        orders.push({ ref: o.order_ref, date: o.order_date, status: o.status, payment: o.payment_status, total: Math.round(total * 100) / 100, items: mine.map((i) => `${i.quantity} x ${i.product_name}`) });
      }
    }
  }
  const thread: ReplyMsg[] = [...rows].reverse().map((m) => ({ direction: m.direction, body: m.body, at: m.occurred_at }));
  const facts = { storeName: name, currency: String((proj as { currency?: string } | null)?.currency ?? 'PKR'), customerName, messages: thread, orders };
  let why = '';
  for (let i = 0; i < 2; i++) {
    let raw: string;
    try { raw = await runModel(cfg, { system: REPLY_SYSTEM, prompt: buildReplyPrompt(facts, req) + (why ? `\nYour previous answer was rejected: ${why}. Fix that.` : ''), effort: 'low', verbosity: 'low', maxTokens: 900 }); } catch (e) { return wrap(e); }
    const r = parseReplies(raw, req.mode); if (r.ok) return { replies: r.replies };
    why = r.why;
  }
  throw new ServiceError('internal', 'The AI could not write a usable reply. Please try again.', 502);
}
