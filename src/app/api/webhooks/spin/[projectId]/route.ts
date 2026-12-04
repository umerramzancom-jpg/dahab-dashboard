import { handleSpinHook } from '@/lib/server/spin';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
export async function POST(req: Request, { params }: { params: Promise<{ projectId: string }> }) { return handleSpinHook(req, (await params).projectId); }
