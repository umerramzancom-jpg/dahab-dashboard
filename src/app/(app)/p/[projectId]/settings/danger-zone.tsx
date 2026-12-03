'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { LOGO_BUCKET } from '@/lib/logo';
import { useProject } from '@/components/project-context';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';

export function DangerZone() {
  const router = useRouter();
  const { project } = useProject();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const del = async () => {
    setBusy(true); setError(null);
    const supabase = createClient();
    const { error } = await supabase.from('projects').delete().eq('id', project.id);
    if (error) { setBusy(false); return setError(error.message); }
    if (project.logo_path) await supabase.storage.from(LOGO_BUCKET).remove([project.logo_path]);   // best effort
    router.replace('/projects'); router.refresh();
  };
  return (
    <Card className="space-y-3 border-red-300">
      <h2 className="font-medium text-red-800">Delete this project</h2>
      <p className="text-sm text-charcoal/80">Permanently deletes <strong>{project.name}</strong> with all of its products, costs, campaigns, ad results, orders, reports and settings. This cannot be undone. Export any CSVs you need first.</p>
      {error && <Notice kind="error">{error}</Notice>}
      <label className="block space-y-1.5 text-sm"><span>Type the project name to confirm</span><Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={project.name} autoComplete="off" /></label>
      <Button variant="outline" className="border-red-400 text-red-800" loading={busy} disabled={typed.trim() !== project.name} onClick={del}>{busy ? 'Deleting…' : 'Delete project permanently'}</Button>
    </Card>
  );
}
