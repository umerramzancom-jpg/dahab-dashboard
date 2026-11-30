import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get('code');
  const rawNext = searchParams.get('next') ?? '/projects';
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/projects'; // no open redirect
  if (code) {
    const { error } = await createClient().then((s) => s.auth.exchangeCodeForSession(code));
    if (!error) return NextResponse.redirect(`${origin}${next}`);
  }
  return NextResponse.redirect(`${origin}/login`);
}
