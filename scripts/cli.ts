import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { txLink } from "../packages/client/src/network.ts";
import { TxError } from "../packages/client/src/send.ts";

/** True when the module at `moduleUrl` is the file Node was asked to run, not one imported by it. */
export function isEntry(moduleUrl: string): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(realpathSync(entry)).href === moduleUrl;
}

/**
 * The message of anything that can be thrown. The RPC client throws plain
 * objects for the server's own errors, and those print as "[object Object]".
 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const code = "code" in error ? ` (server error ${String(error.code)})` : "";
    return `${String(error.message)}${code}`;
  }
  return String(error);
}

/**
 * Runs a script and turns a failure into one plain message and exit code 1.
 * Only the message, the contract error number and the hash are printed, never
 * the error object itself, which can carry request details.
 */
export async function runScript(main: () => Promise<boolean>): Promise<void> {
  try {
    if (!(await main())) process.exitCode = 1;
  } catch (error) {
    console.error(`\nStopped: ${errorMessage(error)}`);
    if (error instanceof TxError) {
      if (error.code !== undefined) console.error(`Contract error number: ${error.code}`);
      if (error.hash !== undefined) {
        console.error(`Transaction hash: ${error.hash}`);
        console.error(`Explorer (only if it reached a ledger): ${txLink(error.hash)}`);
      }
    }
    process.exitCode = 1;
  }
}
