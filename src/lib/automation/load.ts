import { createClient } from '@/lib/supabase/server';
import { DEFAULT_SEGMENTS } from '@/lib/crm/segments';
import type { Step } from './steps';

export interface WorkflowRow { id: string; name: string; template_key: string | null; trigger: string; trigger_value: string | null; steps: Step[]; cap_days: number; status: 'draft' | 'active' | 'paused'; enabled_at: string | null; created_at: string }
export interface WorkflowStats { active: number; completed: number; stopped: number; failed: number; baseline: number; last_run: string | null }
export interface RunRow { id: string; customer_id: string | null; customer_name: string | null; status: string; step_index: number; next_run_at: string | null; attempts: number; last_error: string | null; stop_reason: string | null; started_at: string; finished_at: string | null; baseline: boolean; logs: LogRow[] }
export interface LogRow { step_index: number; kind: string; outcome: string; detail: string | null; created_at: string }
const missing = (m?: string | null) => !!m && /automation_|schema cache|does not exist|42P01|PGRST205/i.test(m);
const COLS = 'id,name,template_key,trigger,trigger_value,steps,cap_days,status,enabled_at,created_at';

export async function loadWorkflows(projectId: string): Promise<{ workflows: (WorkflowRow & { stats: WorkflowStats | null })[]; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('automation_workflows').select(COLS).eq('project_id', projectId).order('created_at', { ascending: false }).limit(200);
  if (error) return { workflows: [], needsMigration: missing(error.message), error: missing(error.message) ? null : error.message };
  const rows = (data ?? []) as WorkflowRow[];
  const stats = await Promise.all(rows.map(async (w) => (w.status === 'draft' ? null : ((await supabase.rpc('automation_stats', { p_workflow: w.id })).data as WorkflowStats | null))));
  return { workflows: rows.map((w, i) => ({ ...w, stats: stats[i] })), needsMigration: false, error: null };
}
export interface TemplateOpt { id: string; name: string; note: string; ok: boolean; params?: number }
export async function loadWorkflow(projectId: string, id: string) {
  const supabase = await createClient();
  const { data } = await supabase.from('automation_workflows').select(COLS).eq('project_id', projectId).eq('id', id).maybeSingle();
  if (!data) return null;
  const [runsRes, et, wt, seg] = await Promise.all([
    supabase.from('automation_runs').select('id,customer_id,status,step_index,next_run_at,attempts,last_error,stop_reason,started_at,finished_at').eq('workflow_id', id).order('started_at', { ascending: false }).limit(100),
    supabase.from('email_templates').select('id,name,kind').eq('project_id', projectId).order('name'),
    supabase.from('whatsapp_templates').select('id,name,language,status,supported,category,param_count').eq('project_id', projectId).order('name'),
    supabase.from('customer_segments').select('id,name').eq('project_id', projectId)]);
  const runs = (runsRes.data ?? []) as Omit<RunRow, 'customer_name' | 'logs' | 'baseline'>[];
  const ids = [...new Set(runs.map((r) => r.customer_id).filter(Boolean))] as string[];
  const [cs, lg] = await Promise.all([
    ids.length ? supabase.from('customers').select('id,name,email').in('id', ids) : Promise.resolve({ data: [] }),
    runs.length ? supabase.from('automation_logs').select('run_id,step_index,kind,outcome,detail,created_at').in('run_id', runs.slice(0, 50).map((r) => r.id)).order('created_at') : Promise.resolve({ data: [] })]);
  const names = new Map(((cs.data ?? []) as { id: string; name: string | null; email: string | null }[]).map((c) => [c.id, c.name || c.email || 'Customer']));
  const logs = new Map<string, LogRow[]>(); for (const l of (lg.data ?? []) as (LogRow & { run_id: string })[]) logs.set(l.run_id, [...(logs.get(l.run_id) ?? []), l]);
  return {
    workflow: data as WorkflowRow,
    runs: runs.map((r) => ({ ...r, customer_name: r.customer_id ? names.get(r.customer_id) ?? 'Customer' : null, baseline: r.status === 'baseline', logs: logs.get(r.id) ?? [] })) as RunRow[],
    emailTemplates: ((et.data ?? []) as { id: string; name: string; kind: string }[]).map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
    waTemplates: ((wt.data ?? []) as { id: string; name: string; language: string; status: string; supported: boolean; category: string; param_count: number }[]),
    segments: [...DEFAULT_SEGMENTS.filter((x) => x.key !== 'all' && x.available).map((x) => ({ key: x.key, name: x.name })), ...((seg.data ?? []) as { id: string; name: string }[]).map((s) => ({ key: `custom:${s.id}`, name: s.name }))],
  };
}
