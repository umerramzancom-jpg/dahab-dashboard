// Email rendering (pure). Templates are plain text with {{variables}}. Everything inserted into HTML is escaped, so a customer's name can never inject markup.
export const VARIABLES: { name: string; label: string }[] = [
  { name: 'customer_name', label: "The customer's name" }, { name: 'customer_email', label: "The customer's email" }, { name: 'order_id', label: 'Order number' }, { name: 'order_total', label: 'Order total' },
  { name: 'order_status', label: 'Order status' }, { name: 'refund_amount', label: 'Refunded amount' }, { name: 'store_name', label: 'Your store name' }, { name: 'product_name', label: 'Product name' },
  { name: 'cart_url', label: 'Link to the cart' }, { name: 'unsubscribe_url', label: 'Unsubscribe link (added automatically to promotional emails)' },
];
const KNOWN = new Set(VARIABLES.map((v) => v.name));
const VAR_RE = /\{\{\s*([a-zA-Z_]+)\s*\}\}/g;
export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/** Variable names used in the text that Andaza does not know (a typo would otherwise print as an empty gap). */
export function unknownVariables(...texts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const m of (t ?? '').matchAll(VAR_RE)) if (!KNOWN.has(m[1])) out.add(m[1]);
  return [...out];
}
export const renderText = (tpl: string, vars: Record<string, string>) => tpl.replace(VAR_RE, (_, k: string) => vars[k] ?? '');

export interface TemplateInput { subject: string; body: string; buttonText?: string | null; buttonUrl?: string | null }
export interface RenderContext { storeName: string; promotional: boolean; unsubscribeUrl?: string; postalAddress?: string | null }
export interface Rendered { subject: string; html: string; text: string }

export function renderEmail(t: TemplateInput, vars: Record<string, string>, ctx: RenderContext): Rendered {
  const v = { ...vars, store_name: vars.store_name ?? ctx.storeName, unsubscribe_url: ctx.unsubscribeUrl ?? vars.unsubscribe_url ?? '' };
  const subject = renderText(t.subject, v).replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const body = renderText(t.body, v).replace(/\r\n/g, '\n').trim();
  const btnText = t.buttonText ? renderText(t.buttonText, v).trim().slice(0, 40) : '', btnUrl = t.buttonUrl ? renderText(t.buttonUrl, v).trim() : '';
  const button = btnText && /^https?:\/\/[^\s"<>]+$/i.test(btnUrl) ? { text: btnText, url: btnUrl } : null;
  const paras = body.split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px;line-height:1.55">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  const footerHtml = ctx.promotional
    ? `<p style="margin:0 0 6px">You are receiving this because you agreed to hear from ${escapeHtml(ctx.storeName)}.${ctx.unsubscribeUrl ? ` <a href="${escapeHtml(ctx.unsubscribeUrl)}" style="color:#7a6a58">Unsubscribe</a>.` : ''}</p>${ctx.postalAddress ? `<p style="margin:0">${escapeHtml(ctx.postalAddress)}</p>` : ''}`
    : `<p style="margin:0">${escapeHtml(ctx.storeName)}</p>`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px 12px;background:#f6f1ea;font-family:Georgia,'Times New Roman',serif;color:#2b2622"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">`
    + `<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fffdf9;border:1px solid #e8dccb;border-radius:8px"><tr><td style="padding:28px 28px 8px;font-size:18px;color:#7a6a58">${escapeHtml(ctx.storeName)}</td></tr>`
    + `<tr><td style="padding:8px 28px 8px;font-size:16px">${paras}${button ? `<p style="margin:8px 0 20px"><a href="${escapeHtml(button.url)}" style="display:inline-block;background:#7a5a3a;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;font-size:15px">${escapeHtml(button.text)}</a></p>` : ''}</td></tr>`
    + `<tr><td style="padding:16px 28px 24px;font-size:12px;color:#8a7f73;border-top:1px solid #efe5d6">${footerHtml}</td></tr></table></td></tr></table></body></html>`;
  const text = [body, button ? `${button.text}: ${button.url}` : '', ctx.promotional ? `You are receiving this because you agreed to hear from ${ctx.storeName}.${ctx.unsubscribeUrl ? `\nUnsubscribe: ${ctx.unsubscribeUrl}` : ''}${ctx.postalAddress ? `\n${ctx.postalAddress}` : ''}` : ctx.storeName].filter(Boolean).join('\n\n');
  return { subject, html, text };
}
export const PREVIEW_VARS: Record<string, string> = { customer_name: 'Ayesha Khan', customer_email: 'ayesha@example.com', order_id: '1042', order_total: 'Rs 4,500.00', order_status: 'Completed', refund_amount: 'Rs 500.00', product_name: 'Gold-plated pendant', cart_url: 'https://example.com/cart' };
