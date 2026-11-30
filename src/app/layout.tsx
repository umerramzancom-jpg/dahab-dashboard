import './globals.css';
import type { Metadata } from 'next';
export const metadata: Metadata = { title: { default: 'ProfitPilot', template: '%s · ProfitPilot' }, description: 'Know your real profit, project by project.' };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: "try{if((localStorage.getItem('profitpilot-theme')||localStorage.getItem('profitpilot-theme'))==='dark')document.documentElement.classList.add('dark')}catch(e){}" }} /></head>
      <body>{children}</body>
    </html>
  );
}
