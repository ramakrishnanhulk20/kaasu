import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseDeployment } from "../packages/client/src/kaasu.ts";
import type { Deployment } from "../packages/client/src/kaasu.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const RECORD_PATH = join(ROOT, "deployments", "testnet.json");
const ARCHIVE_DIR = join(ROOT, "deployments", "archive");
const MAX_ARCHIVE_COPIES = 100;

/** Reads and strictly checks `deployments/testnet.json`. */
export function readRecord(): Deployment {
  if (!existsSync(RECORD_PATH)) {
    throw new Error("There is no deployments/testnet.json yet. Run npm run deploy:testnet first.");
  }
  return parseDeployment(JSON.parse(readFileSync(RECORD_PATH, "utf8")));
}

/**
 * Writes the deployment record. An earlier record is first copied to
 * `deployments/archive/<its ledger>.json` and never overwritten.
 *
 * @returns the archive path when an earlier record was kept.
 */
export function writeRecord(record: Deployment): string | undefined {
  let archived: string | undefined;
  if (existsSync(RECORD_PATH)) {
    mkdirSync(ARCHIVE_DIR, { recursive: true });
    archived = freeArchivePath(earlierLedger());
    copyFileSync(RECORD_PATH, archived, constants.COPYFILE_EXCL);
  }
  writeJson(RECORD_PATH, record);
  return archived;
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, jsonText(value));
}

/** JSON with two-space indents, whole numbers too big for JavaScript numbers written as strings. */
export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, (_key, item: unknown) => (typeof item === "bigint" ? item.toString() : item), 2)}\n`;
}

function earlierLedger(): string {
  try {
    const earlier: unknown = JSON.parse(readFileSync(RECORD_PATH, "utf8"));
    if (typeof earlier === "object" && earlier !== null && "ledger" in earlier) {
      const ledger = earlier.ledger;
      if (typeof ledger === "number" && Number.isSafeInteger(ledger) && ledger > 0) return String(ledger);
    }
  } catch {
    // A damaged earlier record is still kept, under a name that says so.
  }
  return `unreadable-${Date.now()}`;
}

function freeArchivePath(name: string): string {
  for (let copy = 1; copy <= MAX_ARCHIVE_COPIES; copy += 1) {
    const path = join(ARCHIVE_DIR, copy === 1 ? `${name}.json` : `${name}-${copy}.json`);
    if (!existsSync(path)) return path;
  }
  throw new Error(`deployments/archive already holds ${MAX_ARCHIVE_COPIES} copies named ${name}`);
}
