import { requireUser } from '@/lib/load';
import { Card } from '@/components/ui/card';
import { ProfileForm } from './profile-form';

export default async function AccountPage() {
  const { supabase, user } = await requireUser();
  const { data: p } = await supabase.from('profiles').select('full_name,email,business_name,preferred_currency,created_at,plan').eq('id', user.id).maybeSingle();
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="font-serif text-2xl text-brown">Account</h1>
      <Card className="space-y-1 text-sm"><p>Plan: <strong className="capitalize">{p?.plan ?? 'free'}</strong></p><p className="text-xs text-charcoal/60">Plans control how many projects and integrations you can have. Paid plans are not available yet.</p></Card>
      <Card>
        <ProfileForm userId={user.id} email={p?.email ?? user.email ?? ''} created={p?.created_at ?? user.created_at}
          initial={{ fullName: p?.full_name ?? '', businessName: p?.business_name ?? '', currency: p?.preferred_currency ?? 'PKR' }} />
      </Card>
    </div>
  );
}
