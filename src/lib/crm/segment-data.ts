import { createClient } from '@/lib/supabase/server';
import { customerMetrics, groupByCustomer } from './metrics';
import { customMembers, defaultMembers, factsFor, type CustomerFacts, type SegmentDef } from './segments';
import { missingTable, type CustomerRecord } from './load';
import { OPT } from '@/lib/ai/snapshot';
import type { Order } from '@/lib/orders';

export interface CustomSegment { id: string; name: string; description: string | null; match: 'all' | 'any'; rules: SegmentDef['rules']; created_at: string }
export async function loadCustomSegments(projectId: string): Promise<{ segments: CustomSegment[]; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('customer_segments').select('id,name,description,match,rules,created_at').eq('project_id', projectId).order('created_at');
  if (error) return { segments: [], needsMigration: missingTable(error.message) || /customer_segments/.test(error.message), error: missingTable(error.message) ? null : error.message };
  return { segments: (data ?? []) as CustomSegment[], needsMigration: false, error: null };
}

/** Everything the segment screens need: each customer's facts, and who is in which segment (default keys and `custom:<id>`). */
export function segmentMembership(customers: CustomerRecord[], orders: Order[], custom: CustomSegment[], today: string, abandoned: Set<string> = new Set()) {
  const by = groupByCustomer(orders);
  const facts: CustomerFacts[] = customers.map((c) => factsFor(c, by.get(c.id) ?? [], OPT, today, customerMetrics(by.get(c.id) ?? [], OPT, today), abandoned.has(c.id)));
  const members = defaultMembers(facts);
  for (const s of custom) members.set(`custom:${s.id}`, customMembers({ match: s.match, rules: s.rules }, facts));
  return { facts, members };
}
