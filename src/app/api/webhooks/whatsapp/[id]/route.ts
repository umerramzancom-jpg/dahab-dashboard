import { handleWhatsappHook, handleWhatsappVerify } from '@/lib/server/whatsapp';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) { return handleWhatsappVerify(req, (await params).id); }
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) { return handleWhatsappHook(req, (await params).id); }
