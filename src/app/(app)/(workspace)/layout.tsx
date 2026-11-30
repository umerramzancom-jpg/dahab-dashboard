import { requireUser } from '@/lib/load';
import { Shell } from '@/components/shell';
export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const { supabase, user } = await requireUser();
  const { data: profile } = await supabase.from('profiles').select('full_name').eq('id', user.id).maybeSingle();
  return <Shell userName={profile?.full_name || user.email || 'Account'}>{children}</Shell>;
}
