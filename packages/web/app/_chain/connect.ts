import type { Network } from "@kaasu/client";

let loading: ReturnType<typeof importLive> | null = null;
let connecting: Promise<Network> | null = null;

const importLive = () => import("./live.ts");

/** The Stellar library, loaded once for the whole page. A failed load is forgotten, so the next caller tries again. */
export const loadLive = () => {
  loading ??= importLive().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
};

/** One connection for the whole page. A failed try is forgotten, so the next caller tries again. */
export function connect(): Promise<Network> {
  connecting ??= loadLive()
    .then((live) => live.connectTestnet())
    .catch((error: unknown) => {
      connecting = null;
      throw error;
    });
  return connecting;
}
