import { defineConfig } from 'vitest/config';

// Load workspace packages from source, matching customConditions in tsconfig.base.json.
// The rest are Vite's default server conditions, which this setting replaces.
const conditions = ['@social-crm/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: { hookTimeout: 60_000, testTimeout: 30_000 },
});
