import { resolve } from "node:path";
import { createMDX } from "fumadocs-mdx/next";

// The repo root is the tracing root so the page can read deployments/testnet.json
// and the shared client, both of which live outside this package.
const root = resolve(import.meta.dirname, "../..");

/** @type {import("next").NextConfig} */
const config = {
  // A second folder lets a production build run while the dev server keeps its own.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["@kaasu/client"],
  outputFileTracingRoot: root,
  turbopack: { root },
  // Next writes an AGENTS.md into the package on every dev run unless told not to.
  agentRules: false,
  experimental: { agentUpgrade: false },
  devIndicators: false,
};

const withMDX = createMDX();

export default withMDX(config);
