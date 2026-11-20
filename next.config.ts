import type { NextConfig } from "next";

const config: NextConfig = {
  agentRules: false,
  output: "standalone",
  serverExternalPackages: ["postgres"],
  poweredByHeader: false,
};

export default config;
