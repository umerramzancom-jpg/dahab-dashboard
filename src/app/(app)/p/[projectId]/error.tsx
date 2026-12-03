'use client';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
/** Shown instead of a blank screen when a page fails to load. The menu stays usable. */
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="mx-auto max-w-xl pt-10">
      <Card className="space-y-3 text-center">
        <h1 className="font-serif text-2xl text-brown">This page could not load</h1>
        <p className="text-sm text-charcoal/70">Your data is safe. Check your connection and try again. If it keeps happening, open another page from the menu and come back.</p>
        <Button onClick={reset}>Try again</Button>
      </Card>
    </div>
  );
}
