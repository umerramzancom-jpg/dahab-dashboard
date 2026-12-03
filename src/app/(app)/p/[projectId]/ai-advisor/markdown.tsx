import { Fragment, type ReactNode } from 'react';

/** Tiny, safe renderer for the advisor's answers: headings, bullets, paragraphs and **bold**. Everything is rendered as React text (never as HTML). */
function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith('**') && part.endsWith('**') && part.length > 4 ? <strong key={i} className="font-semibold text-charcoal">{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>));
}
export function Answer({ text }: { text: string }) {
  const blocks: ReactNode[] = []; let list: string[] = [];
  const flush = () => { if (list.length) { const items = list; blocks.push(<ul key={`u${blocks.length}`} className="my-2 list-disc space-y-1 pl-5">{items.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>); list = []; } };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const b = line.match(/^[-*•]\s+(.*)$/);
    if (b) { list.push(b[1]); continue; }
    flush();
    if (!line) continue;
    const h = line.match(/^#{1,4}\s+(.*)$/);
    if (h) blocks.push(<h3 key={blocks.length} className="mb-1 mt-4 font-display text-base text-charcoal">{inline(h[1])}</h3>);
    else blocks.push(<p key={blocks.length} className="my-2">{inline(line)}</p>);
  }
  flush();
  return <div className="text-sm leading-relaxed text-charcoal/90">{blocks}</div>;
}
