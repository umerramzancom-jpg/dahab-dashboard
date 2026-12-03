import { handleResendHook } from '@/lib/server/email';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) { return handleResendHook(req, (await params).id); }
