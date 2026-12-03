'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useProject } from '@/components/project-context';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Notice } from '@/components/ui/input';
import { Result } from '@/components/toast';
import { useConfirm } from '@/components/confirm';

export function SampleData() {
  const ask = useConfirm();
  const router = useRouter();
  const { project } = useProject();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const run = async (kind: 'load' | 'delete') => {
    if (kind === 'delete' && !(await ask('Delete all sample data in THIS project (records marked [SAMPLE] / SAMPLE-)? Your own data is not touched, but anything you attached to sample records (for example a real order tagged to the sample campaign) will lose that link.'))) return;
    setBusy(true); setMsg(null);
    const { data, error } = await createClient().rpc(kind === 'load' ? 'seed_sample_data' : 'delete_sample_data', { p_project_id: project.id });
    setBusy(false);
    if (error) return setMsg({ kind: 'error', text: error.message });
    setMsg({ kind: 'ok', text: kind === 'load'
      ? `Loaded ${data.products} products, ${data.campaigns} campaign (${data.ad_sets} ad sets, ${data.ads} ads), ${data.metric_rows} ad result rows and ${data.orders} orders, all marked SAMPLE.`
      : `Deleted ${data.products} sample products, ${data.campaigns} campaign, ${data.metric_rows} ad rows and ${data.orders} orders.` });
    router.refresh();
  };
  return (
    <Card className="space-y-3">
      <h2 className="font-medium">Sample data</h2>
      <p className="text-sm text-charcoal/80">Load a small, clearly marked demo set into this project (3 products at 300 / 700 / 1,400, one campaign with ads, a week of ad results and 24 orders in every status) to see how the dashboard works. Everything is named [SAMPLE] or SAMPLE- and can be deleted in one click without affecting your real data. Amounts are invented, shown in this project&apos;s currency, and are not a benchmark.</p>
      <div className="flex flex-wrap gap-2"><Button variant="outline" loading={busy} onClick={() => run('load')}>Load sample data</Button><Button variant="outline" loading={busy} onClick={() => run('delete')}>Delete sample data</Button></div>
      <Result msg={msg} />
    </Card>
  );
}
