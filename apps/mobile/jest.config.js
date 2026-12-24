const core = '<rootDir>/../../packages/core/src';

module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/test/setup.ts'],
  testMatch: ['<rootDir>/test/**/*.test.{ts,tsx}'],
  testTimeout: 20_000,
  moduleNameMapper: {
    // Load core from source, so that tests need no build. Its imports end in `.js`.
    '^@social-crm/core/client$': `${core}/client.ts`,
    '^(\\.{1,2}/.*)\\.js$': ['$1', '$1.js'],
    // That source is outside this package, where Babel's helpers are not found.
    '^@babel/runtime/(.*)$': require.resolve('@babel/runtime/package.json', {
      paths: [require.resolve('babel-preset-expo')],
    }).replace(/package\.json$/, '$1'),
  },
};
