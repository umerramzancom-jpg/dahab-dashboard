import 'server-only';
import { loadOrders } from '@/lib/load-orders';
import { runDueAutomations, triggerOrder, type AutoDeps } from '@/lib/automation/engine';
import { createWorkflow, deleteWorkflow, retryRun, saveWorkflow, setWorkflowStatus, stopRun } from '@/lib/automation/service';
import { ServiceError } from '@/lib/integrations/service-errors';
import { adminClient } from './admin';
import { audienceOf, emailDeps } from './email';
import { whatsappDeps } from './whatsapp';
import { str } from './api';

export function automationDeps(requestOrigin?: string | null): AutoDeps {
  const admin = adminClient();
  return {
    admin, email: emailDeps(requestOrigin), wa: whatsappDeps(requestOrigin),
    members: async (projectId, key) => {
      const ids = await audienceOf(admin, projectId, key), { orders } = await loadOrders(projectId, admin);
      const count = new Map<string, number>(); for (const o of orders) if (o.customer_id && o.status !== 'cancelled') count.set(o.customer_id, (count.get(o.customer_id) ?? 0) + 1);
      return ids.map((id) => ({ id, orders: count.get(id) ?? 0 }));
    },
  };
}
export const queueOrderAutomations = (origin: string, projectId: string, order: Record<string, unknown>, currency: string) => triggerOrder(automationDeps(origin), projectId, order, currency);

/** Owner actions, called through the shared handle() wrapper (login + same-origin + size limit). */
export async function automationAction(userId: string, body: Record<string, unknown>) {
  const d = { admin: adminClient() }, action = str(body.action);
  switch (action) {
    case 'create': return createWorkflow(d, userId, { projectId: str(body.projectId), starter: body.starter });
    case 'save': return saveWorkflow(d, userId, { id: str(body.id), name: body.name, trigger: body.trigger, trigger_value: body.trigger_value, steps: body.steps, cap_days: body.cap_days });
    case 'status': return setWorkflowStatus(d, userId, { id: str(body.id), status: body.status });
    case 'delete': return deleteWorkflow(d, userId, { id: str(body.id) });
    case 'retry': return retryRun(d, userId, { runId: str(body.runId) });
    case 'stop': return stopRun(d, userId, { runId: str(body.runId) });
    default: throw new ServiceError('invalid_input', 'Unknown action', 400);
  }
}
export const runAutomationCron = (deadline: number) => runDueAutomations(automationDeps(null), deadline);
