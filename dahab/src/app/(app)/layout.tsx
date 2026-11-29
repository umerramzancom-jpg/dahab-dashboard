import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Shell } from '@/components/shell';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const { data: profile } = await supabase.from('profiles').select('full_name,business_name').eq('id', user.id).single();
  return <Shell name={profile?.full_name || user.email || 'Account'} business={profile?.business_name ?? null}>{children}</Shell>;
}
