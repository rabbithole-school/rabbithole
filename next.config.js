/** @type {import("next").NextConfig} */
const nextConfig = {
  // `pnpm typecheck` (tsgo) is the type gate. Next's own type pass repeats it
  // with stock tsc and runs out of memory on a 4 GB heap at this codebase's
  // size, so the build skips it.
  typescript: { ignoreBuildErrors: true },
  reactCompiler: {
    compilationMode: "infer",
    panicThreshold: "none",
  },
  turbopack: {
    root: __dirname,
  },
  async redirects() {
    return [
      {
        source: "/scholar/meta",
        destination: "/scholar",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    // The Convex HTTP-actions origin: foo.convex.cloud → foo.convex.site in
    // the cloud; NEXT_PUBLIC_CONVEX_SITE_URL for a local backend.
    const cloudUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
    const convexSite = (
      cloudUrl && cloudUrl.includes(".convex.cloud")
        ? cloudUrl.replace(".convex.cloud", ".convex.site")
        : process.env.NEXT_PUBLIC_CONVEX_SITE_URL
    )?.replace(/\/+$/, "");
    return [
      {
        source: "/.well-known/oauth-authorization-server",
        destination: "/api/oauth/metadata/authorization-server",
      },
      {
        source: "/.well-known/oauth-authorization-server/:path*",
        destination: "/api/oauth/metadata/authorization-server",
      },
      {
        source: "/.well-known/oauth-protected-resource",
        destination: "/api/oauth/metadata/protected-resource",
      },
      {
        source: "/.well-known/oauth-protected-resource/:path*",
        destination: "/api/oauth/metadata/protected-resource",
      },
      // MCP one-time upload links (convex/mcpUploads.ts): the connector client
      // POSTs a file here and the Convex HTTP action files it.
      ...(convexSite
        ? [
            {
              source: "/api/mcp/upload/:token",
              destination: `${convexSite}/mcp-upload/:token`,
            },
          ]
        : []),
    ];
  },
  experimental: {
    optimizePackageImports: ["@chakra-ui/react"],
  },
};

module.exports = nextConfig;
