import { loadProject } from '@/lib/load';
import { Card } from '@/components/ui/card';

export default async function IntegrationsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { project } = await loadProject(projectId);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="font-serif text-2xl text-brown">Integrations</h1>
      <Card className="space-y-2">
        <h2 className="font-medium">WooCommerce and Meta Ads are not available yet</h2>
        <p className="text-sm text-charcoal/80">Automatic import and sync are being built in the next stages. Until then, {project.name} runs on manual entry and CSV import: add products and costs, record orders (or import a CSV on Orders &amp; Returns) and enter ad results on Ad Performance. Nothing you enter now will be lost when integrations arrive.</p>
        <ul className="list-disc space-y-1 pl-5 text-sm text-charcoal/80">
          <li><strong>WooCommerce:</strong> connect with your store URL and a read-only REST API key; import products and sync orders.</li>
          <li><strong>Meta Ads:</strong> connect with secure OAuth, choose an ad account, sync campaigns, ad sets, ads and insights.</li>
          <li>Multiple stores and ad accounts per project, disconnect and reconnect at any time, history kept when disconnected.</li>
        </ul>
      </Card>
    </div>
  );
}
