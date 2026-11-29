import './globals.css';
import type { Metadata } from 'next';
export const metadata: Metadata = { title: 'DAHAB – Ads Profitability & Testing Dashboard' };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: "try{if(localStorage.getItem('dahab-theme')==='dark')document.documentElement.classList.add('dark')}catch(e){}" }} /></head>
      <body>{children}</body>
    </html>
  );
}
