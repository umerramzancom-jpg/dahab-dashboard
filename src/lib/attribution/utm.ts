// Campaign link tagging (pure). Links in campaign emails and automation messages that point to the owner's own website get
//   utm_source=andaza & utm_medium=email|whatsapp & utm_campaign=<prefix>_<uuid>
// so the website tracker records which message a visit came from. Nothing else about the link changes.
export type TagKind = 'email_campaign' | 'whatsapp_campaign' | 'automation';
export interface Tag { kind: TagKind; id: string; medium: 'email' | 'whatsapp' }
const PREFIX: Record<TagKind, string> = { email_campaign: 'e', whatsapp_campaign: 'w', automation: 'a' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UTM_SOURCE = 'andaza';

export const campaignValue = (t: Pick<Tag, 'kind' | 'id'>) => `${PREFIX[t.kind]}_${t.id}`;
/** Reads utm_campaign back. Anything that is not exactly our format is not ours (so a person's own UTM tags are never mistaken for it). */
export function parseCampaignValue(v: string | null | undefined): { kind: TagKind; id: string } | null {
  const m = /^([ewa])_([0-9a-f-]{36})$/i.exec(String(v ?? '')); if (!m || !UUID.test(m[2])) return null;
  return { kind: m[1].toLowerCase() === 'e' ? 'email_campaign' : m[1].toLowerCase() === 'w' ? 'whatsapp_campaign' : 'automation', id: m[2].toLowerCase() };
}
const bare = (h: string) => h.toLowerCase().replace(/^www\./, '');
export const hostSet = (hosts: Iterable<string>) => new Set([...hosts].map((h) => bare(String(h).replace(/^https?:\/\//i, '').split('/')[0].split(':')[0])).filter(Boolean));

/** Tags one URL, or returns it unchanged when it is not on the owner's website, already has UTM tags, is not http(s), or is an unsubscribe link. */
export function tagUrl(url: string, tag: Tag, hosts: Set<string>): string {
  let u: URL; try { u = new URL(url); } catch { return url; }
  if (!/^https?:$/.test(u.protocol) || !hosts.has(bare(u.hostname)) || /unsubscribe/i.test(u.pathname) || u.searchParams.has('utm_source') || u.searchParams.has('utm_campaign')) return url;
  u.searchParams.set('utm_source', UTM_SOURCE); u.searchParams.set('utm_medium', tag.medium); u.searchParams.set('utm_campaign', campaignValue(tag));
  return u.toString();
}
const unesc = (s: string) => s.replace(/&amp;/g, '&'), esc = (s: string) => s.replace(/&/g, '&amp;');
export function tagHtml(html: string, tag: Tag, hosts: Set<string>): string {
  return html.replace(/href="([^"]+)"/g, (_m, u: string) => `href="${esc(tagUrl(unesc(u), tag, hosts))}"`);
}
export function tagText(text: string, tag: Tag, hosts: Set<string>): string {
  return text.replace(/https?:\/\/[^\s<>"')]+/g, (u) => { const m = /[.,;:!?]+$/.exec(u); const tail = m ? m[0] : ''; return tagUrl(m ? u.slice(0, -tail.length) : u, tag, hosts) + tail; });
}
