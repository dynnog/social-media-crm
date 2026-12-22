'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiError } from '../lib/api-client';

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            // One quiet retry for outages only; a rejected request will be rejected again.
            retry: (failures, error) =>
              failures < 1 && error instanceof ApiError && error.isOutage,
            retryDelay: 300,
            // The API may be on this machine, so it can be reachable while the browser is offline.
            networkMode: 'always',
          },
          mutations: { networkMode: 'always' },
        },
      }),
  );
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
