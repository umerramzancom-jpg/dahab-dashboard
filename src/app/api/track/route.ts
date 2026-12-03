import { handleTrack, handleTrackPreflight } from '@/lib/server/tracking';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function POST(req: Request) { return handleTrack(req); }
export async function OPTIONS(req: Request) { return handleTrackPreflight(req); }
