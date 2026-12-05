import 'server-only';
import { handleTaps, manualAnswer, reask, retryWriteback, sendTracking, runConfirmationSweep, saveSettings, startConfirmation, testWriteAccess, type ConfDeps } from '@/lib/confirmation/engine';
import { ServiceError } from '@/lib/integrations/service-errors';
import { adminClient } from './admin';
import { integrationService } from './integrations';
import { whatsappDeps } from './whatsapp';
import { str } from './api';

export function confirmationDeps(origin?: string | null): ConfDeps {
  return { admin: adminClient(), wa: whatsappDeps(origin), woo: (integrationId) => integrationService().wooClientFor(integrationId) };
}
/** After a store order arrives: ask the customer to confirm. Never throws. */
export const startOrderConfirmation = (origin: string, projectId: string, order: Record<string, unknown>, currency: string) => startConfirmation(confirmationDeps(origin), projectId, order, currency);
/** Button taps from a WhatsApp webhook. Throws on a real failure so Meta delivers the webhook again. */
export const handleConfirmationTaps = (origin: string, taps: { phone: string; payload: string }[]) => handleTaps(confirmationDeps(origin), taps);
export const runConfirmationCron = (deadline: number) => runConfirmationSweep(confirmationDeps(null), deadline);

/** Owner actions, called through the shared handle() wrapper (login + same-origin + size limit). */
export async function confirmationAction(userId: string, body: Record<string, unknown>) {
  const d = confirmationDeps(null), action = str(body.action);
  switch (action) {
    case 'save': return saveSettings(d, userId, body);
    case 'answer': return manualAnswer(d, userId, { id: str(body.id), answer: body.answer });
    case 'retry_sync': return retryWriteback(d, userId, { id: str(body.id) });
    case 'send_tracking': return sendTracking(d, userId, { id: str(body.id), courier: body.courier, trackingId: body.trackingId, eta: body.eta, text: body.text });
    case 'ask_again': return reask(d, userId, { id: str(body.id) });
    case 'test_write': return testWriteAccess(d, userId, { projectId: str(body.projectId) });
    default: throw new ServiceError('invalid_input', 'Unknown action', 400);
  }
}
