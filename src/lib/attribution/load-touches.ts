import { createClient } from '@/lib/supabase/server';

export interface DashTouch { order_id: string; level: 'attributed' | 'influenced'; channel: 'email' | 'whatsapp' }
/** Attribution rows for the dashboard. An empty list when the 0018 update has not been run, so the dashboard keeps working. */
export async function loadTouches(projectId: string): Promise<DashTouch[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('attribution_touchpoints').select('order_id,level,channel').eq('project_id', projectId).limit(20000);
  return error ? [] : ((data ?? []) as DashTouch[]);
}
