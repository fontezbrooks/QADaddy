import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // better-sqlite3 is a native module: load it from node_modules instead of bundling it.
  serverExternalPackages: ["better-sqlite3"],
  // The root of the repository has a package-lock.json too. Without this, Next.js takes that folder for the one of this site.
  turbopack: { root: import.meta.dirname },
};

export default nextConfig;
