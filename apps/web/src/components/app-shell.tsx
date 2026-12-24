'use client';

import type { ReactNode } from 'react';
import { Providers } from '../app/providers';
import { AuthGate } from './auth/auth-gate';
import { DesktopNotifier } from './desktop-notifier';
import { SiteNav } from './site-nav';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <AuthGate>
      {(userId) => (
        // Somebody else who signs in must not see what was loaded for the one before.
        <Providers key={userId}>
          <SiteNav />
          <DesktopNotifier />
          {children}
        </Providers>
      )}
    </AuthGate>
  );
}
