import { unsubscribePreview } from '@/lib/server/email';

export const metadata = { title: 'Unsubscribe', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';
export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params, { done } = await searchParams;
  const r = await unsubscribePreview(token) as { valid: boolean; storeName?: string; already?: boolean };
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12 text-center">
      {!r.valid ? (<><h1 className="font-serif text-2xl text-brown">This link is not valid</h1><p className="mt-2 text-sm text-charcoal/70">It may have been copied incompletely. Reply to the email you received and ask to be removed.</p></>)
        : r.already || done ? (<><h1 className="font-serif text-2xl text-brown">You are unsubscribed</h1><p className="mt-2 text-sm text-charcoal/70">{r.storeName} will not send you marketing emails. You may still receive messages about your orders.</p></>)
        : (<><h1 className="font-serif text-2xl text-brown">Unsubscribe from {r.storeName}?</h1><p className="mt-2 text-sm text-charcoal/70">You will stop receiving marketing emails. Order updates are not affected.</p>
          <form method="post" action={`/api/unsubscribe/${encodeURIComponent(token)}`} className="mt-6"><button type="submit" className="rounded-md bg-brown px-5 py-2.5 text-sm text-white hover:opacity-90">Unsubscribe</button></form></>)}
    </main>
  );
}
