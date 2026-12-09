import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Runs in a container on the server it deploys to (see deploy/).
  output: 'standalone',
  // `pg` loads optional native bindings at runtime; keep it out of the server bundle.
  serverExternalPackages: ['pg'],
};

export default nextConfig;
