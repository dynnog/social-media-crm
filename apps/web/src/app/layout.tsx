import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { DesktopNotifier } from '../components/desktop-notifier';
import { SiteNav } from '../components/site-nav';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'Social CRM',
  description: 'Posts, mentions and replies from all your accounts in one feed.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh font-sans antialiased">
        <SiteNav />
        <Providers>
          <DesktopNotifier />
          {children}
        </Providers>
      </body>
    </html>
  );
}
