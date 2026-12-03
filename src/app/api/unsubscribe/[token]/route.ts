import { handleUnsubscribe } from '@/lib/server/email';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) { return handleUnsubscribe(req, (await params).token); }
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) { return handleUnsubscribe(req, (await params).token); }
