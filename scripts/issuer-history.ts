import { errorMessage } from "./cli.ts";
import type { Line } from "./check-deployment.ts";

const HORIZON = "https://horizon-testnet.stellar.org";
const PAGE = 200;
/** About 10,000 operations. An issuer is locked half a minute after it is born, so more means something is off. */
const MAX_PAGES = 50;

/** The parts of an operation, as the archive reports it, that matter here. */
export type Operation = {
  /** Rises with the order in which the network ran things. */
  id: string;
  type: string;
  source_account: string;
  account?: string;
  to?: string;
  master_key_weight?: number;
  signer_key?: string;
  asset_balance_changes?: { asset_issuer?: string }[] | null;
};

/**
 * Shows that no token of this issuer existed when it was locked.
 *
 * Reads every operation the whole network ran from the issuer's birth to its
 * lock, not only the issuer's own: an issuer can also agree to a call inside
 * somebody else's transaction. After the lock nobody can sign for it, so what
 * strangers send it later says nothing and is not read.
 *
 * Read from Horizon, the network's public archive, because the RPC server
 * forgets after a week.
 */
export async function historyLine(label: string, issuer: string): Promise<Line> {
  const text = `no ${label} token existed when issuer ${issuer} was locked`;
  try {
    let born: Operation | undefined;
    let locked: Operation | undefined;
    for await (const operation of operations(`/accounts/${issuer}/operations`, "0")) {
      born ??= operation;
      if (operation.source_account === issuer && operation.master_key_weight === 0) {
        locked = operation;
        break;
      }
    }
    if (born?.type !== "create_account" || born.account !== issuer) return { ok: false, text, detail: "the archive does not go back to the issuer's birth" };
    if (locked === undefined) return { ok: false, text, detail: "the archive shows no lock" };

    let read = 0;
    let odd = 0;
    for await (const operation of operations("/operations", born.id)) {
      read += 1;
      // Before the lock an issuer may call contracts and nothing else. Above all it may give nobody
      // a second key, which would still work after the lock.
      const outOfPlace = operation.source_account === issuer && operation.type !== "invoke_host_function" && (operation.id !== locked.id || operation.signer_key !== undefined);
      const movedToken = (operation.asset_balance_changes ?? []).some(({ asset_issuer }) => asset_issuer === issuer);
      if (outOfPlace || movedToken) odd += 1;
      if (operation.id === locked.id) return { ok: odd === 0, text, detail: `${read} operations on the whole network from its birth to its lock, ${odd} that created its token or gave somebody a key` };
    }
    return { ok: false, text, detail: "the archive ended before the lock" };
  } catch (error) {
    return { ok: false, text, detail: errorMessage(error) };
  }
}

/** Every successful operation after `cursor`, oldest first, a page at a time. */
async function* operations(path: string, cursor: string): AsyncGenerator<Operation> {
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const response = await fetch(`${HORIZON}${path}?order=asc&limit=${PAGE}&cursor=${cursor}`, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`the archive answered HTTP ${response.status}`);
    const { records } = ((await response.json()) as { _embedded: { records: Operation[] } })._embedded;
    yield* records;
    const last = records.at(-1);
    if (last === undefined) return;
    cursor = last.id;
  }
  throw new Error(`more than ${MAX_PAGES} pages in the archive`);
}
