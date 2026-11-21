import type { NextConfig } from "next";

const config: NextConfig = {
  agentRules: false,
  output: "standalone",
  serverExternalPackages: ["postgres"],
  // The worker runs separately from Next.js and loads the CommonJS entry.
  outputFileTracingIncludes: {
    "/ready": ["./node_modules/postgres/cjs/**/*"],
  },
  poweredByHeader: false,
};

export default config;
