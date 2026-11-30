import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A self-contained server bundle for a small container image.
  output: "standalone",
  // The Hardcharger client and Arrow run from node_modules rather than the server bundle.
  serverExternalPackages: ["@gizmodata/hardcharger", "@gizmodata/chargewire", "apache-arrow"],
  // The pod's root file system is read-only; nothing may need the image optimizer's disk cache.
  images: { unoptimized: true },
  poweredByHeader: false,
};

export default nextConfig;
