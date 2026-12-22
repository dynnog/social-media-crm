import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // The root CLAUDE.md holds this repository's rules; do not generate another file.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
