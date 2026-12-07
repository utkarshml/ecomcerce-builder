import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The theme presets (used for the theme picker's colours) are consumed from source,
  // through the React-free `@framework/theme/presets` entry.
  transpilePackages: ['@framework/theme'],
  // `pg` loads optional native bindings at runtime; keep it out of the server bundle.
  serverExternalPackages: ['pg'],
};

export default nextConfig;
