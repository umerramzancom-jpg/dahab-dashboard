import { Card } from '@/components/ui/card';
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        <h1 className="text-center font-serif text-3xl tracking-wide text-brown">ProfitPilot</h1>
        <Card>{children}</Card>
      </div>
    </main>
  );
}
