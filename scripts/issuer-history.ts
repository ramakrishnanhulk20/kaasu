import { Address, Asset, Operation, StrKey, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import type { AssetRecord } from "../packages/client/src/kaasu.ts";
import type { Network } from "../packages/client/src/network.ts";
import { asksOnlyFor, rootIsCall } from "../packages/client/src/send.ts";
import type { Line } from "./check-deployment.ts";
import { errorMessage } from "./cli.ts";

const HORIZON = "https://horizon-testnet.stellar.org";
const PAGE = 200;
/** About 10,000 transactions. An issuer is locked half a minute after it is born, so more means something is off. */
const MAX_PAGES = 50;

/** A transaction as the archive keeps it. The token rises with the order in which the network ran things. */
export type Archived = { paging_token: string; envelope_xdr: string };

/**
 * Shows that the issuer was only born, set up and locked, so that no token of
 * its own existed when it was locked and nobody was left able to make one.
 *
 * Reads every transaction the whole network ran from the ledger of its birth
 * to the end of the ledger of its lock. Whatever an issuer signs carries its
 * key, even a permission inside somebody else's transaction, so every
 * transaction with that key in it has to be one of the few steps below. There
 * is no list of tricks to look for: anything unexpected fails.
 *
 * The token may be handed to `admin` and to nobody before it, because a first
 * owner could make tokens and pass it on.
 *
 * After the lock nobody can sign for the issuer, so later ledgers say nothing.
 * Read from Horizon, the network's public archive, because the RPC server
 * forgets after a week.
 */
export async function historyLine(net: Network, label: string, asset: AssetRecord, admin: string): Promise<Line> {
  const { issuer } = asset;
  const text = `${label} issuer ${issuer} was set up and locked, made no token and left nobody a way to make one`;
  try {
    const key = Buffer.from(StrKey.decodeEd25519PublicKey(issuer));
    const token = new Asset(asset.code, issuer).contractId(net.passphrase);
    const first = await transactions(`/accounts/${issuer}/transactions`, "0").next();
    if (first.done === true) return { ok: false, text, detail: "the archive does not know this issuer" };

    const steps: Step[] = [];
    let read = 0;
    let lockLedger: bigint | undefined;
    // An archive's token holds the ledger number in its upper half.
    for await (const { paging_token, envelope_xdr } of transactions("/transactions", (ledgerOf(first.value.paging_token) << 32n).toString())) {
      if (lockLedger !== undefined && ledgerOf(paging_token) > lockLedger) break;
      read += 1;
      if (!Buffer.from(envelope_xdr, "base64").includes(key)) continue;
      const step = stepOf(TransactionBuilder.fromXDR(envelope_xdr, net.passphrase), issuer, { token, admin });
      steps.push(step);
      if (step === "locked") lockLedger = ledgerOf(paging_token);
    }
    const ok = steps.length > 1 && steps.every((step, i) => step === (i === 0 ? "born" : i === steps.length - 1 ? "locked" : "set up"));
    return { ok, text, detail: `${read} transactions on the whole network in that time, ${steps.length} with its key in them: ${steps.join(", ")}` };
  } catch (error) {
    return { ok: false, text, detail: errorMessage(error) };
  }
}

type Step = "born" | "set up" | "locked" | "UNEXPECTED";

function stepOf(tx: ReturnType<typeof TransactionBuilder.fromXDR>, issuer: string, handover: { token: string; admin: string }): Step {
  if (!(tx instanceof Transaction)) return "UNEXPECTED";
  const [op, ...more] = tx.operations;
  // One operation each. The network checks signatures before it runs the first, so a lock could be
  // followed by a payment that was already accepted, and a birth by a second key.
  if (op === undefined || more.length > 0) return "UNEXPECTED";
  if (op.type === "createAccount") return op.destination === issuer ? "born" : "UNEXPECTED";
  // An operation can name an account of its own, and a lock on another account is no lock.
  if (tx.source !== issuer || op.source !== undefined) return "UNEXPECTED";
  if (op.type === "setOptions") {
    const { type: _, masterWeight, ...others } = op;
    return masterWeight === 0 && Object.values(others).every((value) => value === undefined) ? "locked" : "UNEXPECTED";
  }
  if (op.type !== "invokeHostFunction") return "UNEXPECTED";
  // Its permission may cover this very call and nothing below or beside it, or new code could act
  // in its name while it is being created.
  if (!(op.auth ?? []).every((entry) => rootIsCall(entry, op.func) && asksOnlyFor(entry.rootInvocation.subInvocations, []))) return "UNEXPECTED";
  switch (op.func.type) {
    case "hostFunctionTypeUploadContractWasm":
    case "hostFunctionTypeCreateContract":
    case "hostFunctionTypeCreateContractV2":
      return "set up";
    case "hostFunctionTypeInvokeContract": {
      const expected = Operation.invokeContractFunction({ contract: handover.token, function: "set_admin", args: [Address.fromString(handover.admin).toScVal()] });
      const { body } = expected;
      return body.type === "invokeHostFunction" && op.func.equals(body.invokeHostFunctionOp.hostFunction) ? "set up" : "UNEXPECTED";
    }
    default:
      return "UNEXPECTED";
  }
}

function ledgerOf(pagingToken: string): bigint {
  return BigInt(pagingToken) >> 32n;
}

/** Every successful transaction after `cursor`, oldest first, a page at a time. */
async function* transactions(path: string, cursor: string): AsyncGenerator<Archived, undefined> {
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const response = await fetch(`${HORIZON}${path}?order=asc&limit=${PAGE}&cursor=${cursor}`, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`the archive answered HTTP ${response.status}`);
    const { records } = ((await response.json()) as { _embedded: { records: Archived[] } })._embedded;
    yield* records;
    const last = records.at(-1);
    if (last === undefined) return;
    cursor = last.paging_token;
  }
  throw new Error(`more than ${MAX_PAGES} pages in the archive`);
}
