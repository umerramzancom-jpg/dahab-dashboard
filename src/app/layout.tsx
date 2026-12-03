import './globals.css';
import type { Metadata } from 'next';
import { ToastProvider } from '@/components/toast';
import { ConfirmProvider } from '@/components/confirm';
import { NavProgress } from '@/components/nav-progress';
export const metadata: Metadata = { title: { default: 'Andaza', template: '%s · Andaza' }, description: 'Know your real profit, project by project.' };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: "try{if((localStorage.getItem('andaza-theme')||localStorage.getItem('profitpilot-theme')||localStorage.getItem('dahab-theme'))==='dark')document.documentElement.classList.add('dark')}catch(e){}" }} /></head>
      <body><ToastProvider><ConfirmProvider><NavProgress />{children}</ConfirmProvider></ToastProvider></body>
    </html>
  );
}
