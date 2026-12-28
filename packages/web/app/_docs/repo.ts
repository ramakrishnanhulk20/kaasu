import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Finds the repository root by walking up until the deployment record is
 * there, so the docs read the same files whatever folder the build runs in.
 */
function findRoot(): string {
  let folder = process.cwd();
  for (let step = 0; step < 6; step += 1) {
    if (existsSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ folder, "deployments", "testnet.json"))) return folder;
    folder = dirname(folder);
  }
  throw new Error("The docs could not find the repository root (deployments/testnet.json).");
}

const root = findRoot();

export const repoRoot = () => root;

/** Text of a file in the repository. Throws when it is missing, so a build never ships a page with a hole. */
export function repoText(path: string): string {
  // The docs read these files only while they are built, so there is no reason to ship the whole repository with them.
  return readFileSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ root, path), "utf8");
}

export function repoJson<T>(path: string): T {
  return JSON.parse(repoText(path)) as T;
}
