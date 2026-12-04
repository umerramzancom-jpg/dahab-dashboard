export interface Project {
  id: string; name: string; website_url: string | null; business_name: string | null; industry: string | null; description: string | null;
  currency: string; timezone: string; logo_path: string | null; created_at: string;
}
export const PROJECT_COLS = 'id,name,website_url,business_name,industry,description,currency,timezone,logo_path,created_at';
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Host name for display ("shop.example"), or null. */
export const siteName = (url: string | null) => { if (!url) return null; try { return new URL(url).host.replace(/^www\./, ''); } catch { return null; } };
export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
export const PROJECT_NAV = [
  { slug: 'dashboard', title: 'Dashboard' }, { slug: 'products', title: 'Products' }, { slug: 'unit-economics', title: 'Unit Economics' },
  { slug: 'breakeven-roas', title: 'Breakeven ROAS' }, { slug: 'budget-calculator', title: 'Budget Calculator' }, { slug: 'ab-testing-planner', title: 'AB Testing Planner' },
  { slug: 'campaigns', title: 'Campaigns' }, { slug: 'ad-performance', title: 'Ad Performance' }, { slug: 'orders-returns', title: 'Orders & Returns' },
  { slug: 'profitability-reports', title: 'Profitability Reports' }, { slug: 'ai-advisor', title: 'AI Advisor' }, { slug: 'customers', title: 'Customers' }, { slug: 'tracking', title: 'Website tracking' }, { slug: 'email', title: 'Email' }, { slug: 'whatsapp', title: 'WhatsApp' }, { slug: 'automations', title: 'Automations' }, { slug: 'campaign-analytics', title: 'Campaign analytics' }, { slug: 'order-confirmation', title: 'Order confirmation' }, { slug: 'spin-wheel', title: 'Spin and win' }, { slug: 'integrations', title: 'Integrations' }, { slug: 'settings', title: 'Project Settings' },
] as const;
