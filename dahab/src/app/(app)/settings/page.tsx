import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Card } from '@/components/ui/card';
import { ProfileForm } from './profile-form';
import { SampleData } from './sample-data';
export default async function Settings() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const { data: p } = await supabase.from('profiles').select('full_name,email,business_name,preferred_currency,created_at').eq('id', user.id).single();
  return (
    <div className="max-w-xl space-y-4">
      <h1 className="font-serif text-2xl text-brown">Settings</h1>
      <Card>
        <ProfileForm userId={user.id} email={p?.email ?? user.email ?? ''} created={p?.created_at ?? user.created_at}
          initial={{ fullName: p?.full_name ?? '', businessName: p?.business_name ?? '', currency: (p?.preferred_currency ?? 'PKR') as 'PKR' }} />
      </Card>
      <SampleData />
    </div>
  );
}
