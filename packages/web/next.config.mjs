import { resolve } from "node:path";

// The repo root is the tracing root so the page can read deployments/testnet.json
// and the shared client, both of which live outside this package.
const root = resolve(import.meta.dirname, "../..");

/** @type {import("next").NextConfig} */
const config = {
  transpilePackages: ["@kaasu/client"],
  outputFileTracingRoot: root,
  turbopack: { root },
  // Next writes an AGENTS.md into the package on every dev run unless told not to.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
