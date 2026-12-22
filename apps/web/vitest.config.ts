import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Load @social-crm/core from source, matching customConditions in tsconfig.base.json.
  // The rest are Vite's default browser conditions, which this setting replaces.
  resolve: { conditions: ['@social-crm/source', 'module', 'browser', 'development|production'] },
  css: { postcss: { plugins: [] } },
  test: { environment: 'happy-dom', setupFiles: ['./test/setup.ts'] },
});
