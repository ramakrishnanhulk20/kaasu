import { connectTestnet } from "@kaasu/client";
import type { Network } from "@kaasu/client";

let connecting: Promise<Network> | null = null;

/** One connection for the whole page. A failed try is forgotten, so the next caller tries again. */
export function connect(): Promise<Network> {
  connecting ??= connectTestnet().catch((error: unknown) => {
    connecting = null;
    throw error;
  });
  return connecting;
}
