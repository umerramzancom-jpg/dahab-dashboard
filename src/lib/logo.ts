import type { SupabaseClient } from '@supabase/supabase-js';
export const LOGO_BUCKET = 'project-logos';
/** Short-lived signed URLs for private project logos. Returns a map path -> url (missing on error). */
export async function signedLogoUrls(supabase: SupabaseClient, paths: (string | null)[]): Promise<Record<string, string>> {
  const unique = [...new Set(paths.filter((p): p is string => !!p))];
  if (unique.length === 0) return {};
  const { data } = await supabase.storage.from(LOGO_BUCKET).createSignedUrls(unique, 3600);
  const out: Record<string, string> = {};
  for (const r of data ?? []) if (r.path && r.signedUrl) out[r.path] = r.signedUrl;
  return out;
}
