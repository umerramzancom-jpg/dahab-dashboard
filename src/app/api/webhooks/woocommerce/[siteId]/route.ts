import { handleWebhook } from '@/lib/server/tracking';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
export async function POST(req: Request, { params }: { params: Promise<{ siteId: string }> }) { return handleWebhook(req, (await params).siteId); }
