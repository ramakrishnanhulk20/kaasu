import {
  Account,
  Operation,
  StrKey,
  TransactionBuilder,
  authorizeEntry,
  humanizeEvents,
  inspectAuthEntry,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import type { Keypair, SorobanDataBuilder, SorobanEvent, Transaction, xdr } from "@stellar/stellar-sdk";
import type { Network } from "./network.ts";

/** 10 XLM in stroops. At or above it nothing is sent until the caller has agreed to that very fee. */
export const FEE_CAP_STROOPS = 100_000_000n;
/** 100 XLM. Deploying pays for the longest life of the code up front, which no user call does. */
export const DEPLOY_FEE_CAP_STROOPS = 1_000_000_000n;
/**
 * 0.5 XLM on top of the simulated resource fee. Storage rent grows with every
 * ledger that closes between simulation and execution, and a fee one stroop
 * short fails the call. The network refunds what is not used.
 */
const RESOURCE_FEE_MARGIN_STROOPS = 5_000_000n;
/** About two minutes, the life of the transaction it belongs to. */
const AUTH_VALID_LEDGERS = 24;
/**
 * What is offered for a place in a ledger, in stroops: 0.1 XLM, then 1 XLM when
 * a transaction was crowded out or the queue was full. The network charges the going rate, which is
 * 100 stroops on a quiet day, so a high offer costs nothing until it is needed.
 */
const PLACE_OFFERS = ["1000000", "10000000"] as const;
const TX_VALID_SECS = 120;
const POLL_ATTEMPTS = 60;
const RETRY_WAIT_MS = 2_000;
const LOOK_WAIT_MS = 1_000;
/** How long after the last valid second to keep asking a server that will not say. */
const UNKNOWN_AFTER_SECS = 60;
const SERVER_TRIES = 4;
// Simulation never checks the source of a read, so the all-zero key, which nobody holds, will do.
const READ_SOURCE = StrKey.encodeEd25519PublicKey(new Uint8Array(32));

export type Sent = {
  hash: string;
  ledger: number;
  /** Close time of the ledger that took the transaction, in seconds. */
  closedAt: number;
  value: unknown;
  events: SorobanEvent[];
};

export class TxError extends Error {
  readonly code: number | undefined;
  readonly hash: string | undefined;

  constructor(message: string, code?: number, hash?: string) {
    super(message);
    this.name = "TxError";
    this.code = code;
    this.hash = hash;
  }
}

/** The fee is above what the caller allowed. Nothing was signed for the network and nothing was sent. */
export class FeeTooHigh extends TxError {
  readonly fee: bigint;

  constructor(fee: bigint, cap: bigint) {
    super(`the fee would be ${xlm(fee)} XLM, at or above the limit of ${xlm(cap)} XLM; nothing was sent`);
    this.name = "FeeTooHigh";
    this.fee = fee;
  }
}

/** The transaction can never land any more, and neither can anything signed for it. */
class NeverLanded extends TxError {}
/** The server's queue was full of higher offers, and it did not take the transaction. */
class TurnedAway extends TxError {}
/** The account's number in this transaction has been used already. */
class NumberUsed extends TxError {}
/** The transaction is in a ledger and did nothing but use up its number. */
class FailedInLedger extends TxError {}
/** Nobody knows, and the hash inside is the one to look up. */
export class NotKnown extends TxError {
  constructor(hash?: string) {
    super("the server does not say what happened to the transaction, so it is not known yet", undefined, hash);
  }
}

/** A contract call that a signer agrees to, with every call it may make in that signer's name. */
export type Call = {
  contract: string;
  method: string;
  args: xdr.ScVal[];
  inner?: Call[];
  /** The network asks for it only sometimes, such as opening a token line that may already be open. */
  optional?: boolean;
};

export type SendOptions = {
  /** Everyone besides the source who has to sign. */
  signers?: Keypair[];
  /** For each signer's address, the calls inside this one that need that signer's permission. None unless listed. */
  inner?: Record<string, Call[]>;
  /** Nothing is sent at or above it. Pass a higher one only after a person has seen the fee and agreed. */
  feeCap?: bigint;
};

/**
 * Sends one contract operation and waits for its final result.
 *
 * Simulates, then signs the authorization entry of every party other than the
 * source with that party's key, and simulates again so the footprint and fee
 * cover the signature checks. The source signs the transaction and pays. A
 * signature lives no longer than its transaction.
 *
 * Refuses, before anything is signed: a permission from the source that is not
 * tied to this transaction, an entry that is not exactly the call in
 * `op` with exactly the inner calls listed for that signer, an entry for a
 * party whose key was not given, and a fee at or above `feeCap`. The inner
 * calls matter most: they are reported by a server, and a contract further
 * down that somebody else can change may ask for more than its share.
 *
 * @throws TxError with the contract error number and the transaction hash when there is one.
 */
export async function send(net: Network, op: xdr.Operation, source: Keypair, options: SendOptions = {}): Promise<Sent> {
  const account = source.publicKey();
  const sequence = await sequenceOf(net, account);
  // A server that cannot say counts as moved: then nobody knows either.
  const moved = async (): Promise<boolean> => (await sequenceOf(net, account).catch(() => undefined)) !== sequence;
  let first: TxError | undefined;
  for (const offer of PLACE_OFFERS) {
    // Both tries carry the same account number, so the network itself can take only one of
    // them. A number that has moved means the first may have landed.
    if (first !== undefined && (await moved())) throw new NotKnown(first.hash);
    try {
      return await sendOnce(net, op, source, options, offer, sequence);
    } catch (error) {
      // The second may be refused only because the first has landed after all.
      const settledItself = error instanceof FailedInLedger || error instanceof NotKnown;
      if (first !== undefined && !settledItself && (error instanceof NumberUsed || (await moved()))) throw new NotKnown(first.hash);
      if (!(error instanceof NeverLanded || error instanceof TurnedAway)) throw error;
      first = error;
    }
  }
  throw first ?? new TxError("nothing was sent");
}

async function sequenceOf(net: Network, account: string): Promise<string> {
  return (await steady(() => net.server.getAccount(account))).sequenceNumber();
}

async function sendOnce(net: Network, op: xdr.Operation, source: Keypair, options: SendOptions, offer: string, sequence: string): Promise<Sent> {
  const { signers = [], inner = {}, feeCap = FEE_CAP_STROOPS } = options;
  if (op.body.type !== "invokeHostFunction") {
    throw new TxError("send takes a contract operation only; use sendClassic for the rest");
  }
  if (op.sourceAccount !== null) {
    throw new TxError("the operation must not name a source account of its own");
  }
  const hostFunction = op.body.invokeHostFunctionOp.hostFunction;
  // A fresh Account each time, because building a transaction moves the sequence number on.
  const build = (operation: xdr.Operation, lastLedger?: number): Transaction => {
    const builder = new TransactionBuilder(new Account(source.publicKey(), sequence), {
      fee: offer,
      networkPassphrase: net.passphrase,
    });
    if (lastLedger !== undefined) builder.setLedgerbounds(0, lastLedger + 1);
    return builder.addOperation(operation).setTimeout(TX_VALID_SECS).build();
  };

  let raw = build(op);
  let sim = await simulate(net, raw, "record");
  const entries = sim.result?.auth ?? [];
  for (const entry of entries) {
    const { address, credentialType } = inspectAuthEntry(entry);
    const signer = address ?? source.publicKey();
    // The source agrees by signing the transaction, which can land once. A separate permission
    // from it could be used in another transaction as well.
    const loose = credentialType !== "sourceAccount" && signer === source.publicKey();
    if (loose || !rootIsCall(entry, hostFunction) || !asksOnlyFor(entry.rootInvocation.subInvocations, inner[signer] ?? [])) {
      throw new TxError("the server asked for a signature on a call that was not agreed to; nothing was signed");
    }
  }

  let lastLedger: number | undefined;
  if (entries.some((entry) => inspectAuthEntry(entry).credentialType !== "sourceAccount")) {
    const keys = new Map(signers.map((key) => [key.publicKey(), key]));
    const validUntil = sim.latestLedger + AUTH_VALID_LEDGERS;
    lastLedger = validUntil;
    const signed = await Promise.all(
      entries.map((entry) => {
        const info = inspectAuthEntry(entry);
        if (info.credentialType === "sourceAccount") return entry;
        const key = info.address === null ? undefined : keys.get(info.address);
        if (key === undefined) {
          throw new TxError(
            `the call needs a signature from ${info.address ?? "an unnamed party"}, and no key for it was given`,
          );
        }
        return authorizeEntry(entry, key, validUntil, net.passphrase);
      }),
    );
    raw = build(Operation.invokeHostFunction({ func: hostFunction, auth: signed }), lastLedger);
    sim = await simulate(net, raw, "enforce");
  }

  const simulatedFee = BigInt(sim.transactionData.build().resourceFee);
  sim.transactionData.setResourceFee((simulatedFee + RESOURCE_FEE_MARGIN_STROOPS).toString());
  const tx = rpc.assembleTransaction(raw, sim).build();
  const fee = BigInt(tx.fee);
  if (fee >= feeCap) throw new FeeTooHigh(fee, feeCap);
  tx.sign(source);
  return submit(net, tx, lastLedger);
}

/**
 * True when the calls a server reports are the agreed ones, in order, each
 * with its exact contract, function, arguments and inner calls. An optional
 * one may be missing. Nothing may be added, at any depth.
 */
export function asksOnlyFor(found: xdr.SorobanAuthorizedInvocation[], agreed: Call[]): boolean {
  let next = 0;
  for (const call of agreed) {
    const candidate = found[next];
    if (candidate !== undefined && isCall(candidate, call) && asksOnlyFor(candidate.subInvocations, call.inner ?? [])) next += 1;
    else if (!call.optional) return false;
  }
  return next === found.length;
}

function isCall({ function: asked }: xdr.SorobanAuthorizedInvocation, call: Call): boolean {
  if (asked.type !== "sorobanAuthorizedFunctionTypeContractFn") return false;
  const { body } = Operation.invokeContractFunction({ contract: call.contract, function: call.method, args: call.args });
  if (body.type !== "invokeHostFunction") return false;
  const { hostFunction } = body.invokeHostFunctionOp;
  return hostFunction.type === "hostFunctionTypeInvokeContract" && asked.contractFn.equals(hostFunction.invokeContract);
}

function xlm(stroops: bigint): string {
  return `${stroops / 10_000_000n}.${(stroops % 10_000_000n).toString().padStart(7, "0").slice(0, 2)}`;
}

/** A call the network turned down because someone who had to sign did not. */
export type Refusal = { hash: string; ledger: number; missing: string[] };

/**
 * Sends a call that `source` has no right to make, so the network's refusal
 * is on record with a link. Everything about the transaction is in order
 * except the signatures of the people it would take from.
 *
 * @throws TxError when `source` was allowed to make the call, when the call
 * would fail for some other reason, or when the network let it through.
 */
export async function sendWithoutPermission(net: Network, op: xdr.Operation, source: Keypair): Promise<Refusal> {
  const account = await steady(() => net.server.getAccount(source.publicKey()));
  const raw = new TransactionBuilder(account, { fee: PLACE_OFFERS[0], networkPassphrase: net.passphrase })
    .addOperation(op)
    .setTimeout(TX_VALID_SECS)
    .build();
  const sim = await simulate(net, raw, "record");
  const entries = sim.result?.auth ?? [];
  const own = entries.filter((entry) => inspectAuthEntry(entry).credentialType === "sourceAccount");
  const missing = entries
    .filter((entry) => !own.includes(entry))
    .map((entry) => inspectAuthEntry(entry).address ?? "an unnamed party");
  if (missing.length === 0 || sim.result === undefined) {
    throw new TxError("this signer is allowed to make the call, so there is nothing to refuse");
  }
  sim.result.auth = own;
  const tx = rpc.assembleTransaction(raw, sim).build();
  tx.sign(source);

  let hash: string;
  try {
    hash = (await submit(net, tx)).hash;
  } catch (error) {
    if (!(error instanceof TxError) || error.hash === undefined) throw error;
    const { hash: refused } = error;
    const seen = await steady(() => net.server.getTransaction(refused));
    if (seen.status === rpc.Api.GetTransactionStatus.FAILED && saysUnauthorized(rpc.inspectDiagnosticEvents(seen))) {
      return { hash: error.hash, ledger: seen.ledger, missing };
    }
    throw new TxError(`refused, but not for a missing signature: ${error.message}`, error.code, error.hash);
  }
  throw new TxError("THE NETWORK LET THROUGH a call this signer had no right to make", undefined, hash);
}

/**
 * Sends one classic operation (anything that is not a contract call) signed by
 * `source`, and waits for its final result.
 *
 * @throws TxError with the network's result code and the transaction hash.
 */
export async function sendClassic(net: Network, op: xdr.Operation, source: Keypair): Promise<Sent> {
  const kind = op.body.type;
  if (kind === "invokeHostFunction" || kind === "extendFootprintTtl" || kind === "restoreFootprint") {
    throw new TxError("sendClassic takes classic operations only; use send for contract calls");
  }
  const account = await steady(() => net.server.getAccount(source.publicKey()));
  const tx = new TransactionBuilder(account, { fee: PLACE_OFFERS[0], networkPassphrase: net.passphrase })
    .addOperation(op)
    .setTimeout(TX_VALID_SECS)
    .build();
  tx.sign(source);
  return submit(net, tx);
}

/**
 * Sends the one operation that lengthens the life of ledger entries, named in
 * `entries`. It changes no value and needs nobody's permission.
 *
 * @throws TxError with the network's result code and the transaction hash.
 */
export async function sendUpkeep(net: Network, op: xdr.Operation, entries: SorobanDataBuilder, source: Keypair, feeCap = DEPLOY_FEE_CAP_STROOPS): Promise<Sent> {
  if (op.body.type !== "extendFootprintTtl") throw new TxError("sendUpkeep only lengthens lives");
  const account = await steady(() => net.server.getAccount(source.publicKey()));
  const raw = new TransactionBuilder(account, { fee: PLACE_OFFERS[0], networkPassphrase: net.passphrase })
    .addOperation(op)
    .setSorobanData(entries.build())
    .setTimeout(TX_VALID_SECS)
    .build();
  const sim = await simulate(net, raw);
  const tx = rpc.assembleTransaction(raw, sim).build();
  const fee = BigInt(tx.fee);
  if (fee >= feeCap) throw new FeeTooHigh(fee, feeCap);
  tx.sign(source);
  return submit(net, tx);
}

/**
 * Calls a contract function by simulation only and returns its decoded result.
 * Nothing is signed or sent.
 *
 * @throws TxError with the contract error number when the call fails.
 */
export async function read(
  net: Network,
  contract: string,
  method: string,
  args: xdr.ScVal[] = [],
): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(READ_SOURCE, "0"), {
    fee: PLACE_OFFERS[0],
    networkPassphrase: net.passphrase,
  })
    .addOperation(Operation.invokeContractFunction({ contract, function: method, args }))
    .setTimeout(TX_VALID_SECS)
    .build();
  const sim = await simulate(net, tx, "record");
  if (sim.result === undefined) throw new TxError(`${method} gave no result`);
  return scValToNative(sim.result.retval);
}

/**
 * Waits, checking once a second for up to a minute, for a transaction someone
 * else sent, such as Friendbot's.
 *
 * @throws TxError when it failed or was not seen in time.
 */
export async function waitForTransaction(
  server: rpc.Server,
  hash: string,
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const found = await steady(() =>
    server.pollTransaction(hash, { attempts: POLL_ATTEMPTS, sleepStrategy: rpc.BasicSleepStrategy }),
  );
  if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return found;
  if (found.status === rpc.Api.GetTransactionStatus.FAILED) throw failure(found, hash);
  throw new TxError(`the transaction was not confirmed within ${POLL_ATTEMPTS} seconds`, undefined, hash);
}

/**
 * Asks the public server again when it fails to answer. For questions only,
 * which change nothing. Sending has its own rule in `submit`. A contract's own
 * refusal is an answer and never comes through here.
 */
async function steady<T>(ask: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await ask();
    } catch (error) {
      if (tries >= SERVER_TRIES) throw new TxError(`the test network's server did not answer: ${serverMessage(error)}`);
      await sleep(RETRY_WAIT_MS * tries);
    }
  }
}

/** The server's own errors arrive as plain objects, which print as "[object Object]". */
function serverMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return `${String(error.message)}${"code" in error ? ` (${String(error.code)})` : ""}`;
  }
  return String(error);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function simulate(
  net: Network,
  tx: Transaction,
  mode?: rpc.Api.SimulationAuthMode,
): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
  const sim = await steady(() => net.server.simulateTransaction(tx, undefined, mode));
  if (rpc.Api.isSimulationError(sim)) {
    const firstLine = sim.error.split("\n", 1)[0] ?? sim.error;
    throw new TxError(`the network refused the call in simulation: ${firstLine}`, contractErrorCode(sim.error));
  }
  if (rpc.Api.isSimulationRestore(sim)) {
    throw new TxError("the call touches an archived record that must be restored first; nothing was sent");
  }
  return sim;
}

/**
 * Sends a signed transaction and reports what the ledger did with it.
 *
 * A send can be accepted while its answer is lost. The second send is then
 * refused, because the first has used up the account's number. So once an
 * answer has been lost, no refusal counts: only the ledger does.
 */
async function submit(net: Network, tx: Transaction, lastLedger = 0): Promise<Sent> {
  const hash = toHex(tx.hash());
  let sent: rpc.Api.SendTransactionResponse | undefined;
  let answerLost = false;
  for (let tries = 1; tries <= SERVER_TRIES; tries += 1) {
    try {
      sent = await net.server.sendTransaction(tx);
      if (sent.status !== "TRY_AGAIN_LATER") break;
    } catch {
      sent = undefined;
      answerLost = true;
    }
    if (tries < SERVER_TRIES) await sleep(RETRY_WAIT_MS * tries);
  }
  if (!answerLost && sent?.status === "ERROR") {
    const Refused = sent.errorResult?.result.type === "txBadSeq" ? NumberUsed : TxError;
    throw new Refused(
      `the network refused the transaction: ${resultText(sent.errorResult)}`,
      firstContractError(rpc.inspectDiagnosticEvents(sent)),
      hash,
    );
  }
  if (!answerLost && sent?.status === "TRY_AGAIN_LATER") {
    throw new TurnedAway("the network was too busy to take the transaction", undefined, hash);
  }
  const done = await settled(net, tx, hash, lastLedger);
  return {
    hash,
    ledger: done.ledger,
    closedAt: done.createdAt,
    value: done.returnValue === undefined ? undefined : scValToNative(done.returnValue),
    events: humanizeEvents(done.events?.contractEventsXdr?.flat() ?? []),
  };
}

/**
 * Looks once a second until the transaction is in a ledger, and always ends.
 *
 * "Never" is said only when a ledger has closed after the last valid second,
 * this computer's clock has passed it too, and every signature inside has run
 * out. So a server with a wrong clock cannot call a live payment lost, and
 * nobody can still use what the other party signed. When the server will not say, the answer is
 * that nobody knows, with the hash to look it up by. A caller must then ask
 * the contract what happened before it sends anything again.
 */
async function settled(
  net: Network,
  tx: Transaction,
  hash: string,
  lastLedger: number,
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const lastValid = Number(tx.timeBounds?.maxTime ?? 0);
  if (lastValid === 0) throw new TxError("a transaction without an end time cannot be waited for", undefined, hash);
  for (;;) {
    const seen = await net.server.getTransaction(hash).catch(() => undefined);
    if (seen?.status === rpc.Api.GetTransactionStatus.SUCCESS) return seen;
    if (seen?.status === rpc.Api.GetTransactionStatus.FAILED) throw failure(seen, hash);
    const now = Date.now() / 1_000;
    if (now > lastValid && Number(seen?.latestLedgerCloseTime) > lastValid && (lastLedger === 0 || Number(seen?.latestLedger) > lastLedger)) {
      throw new NeverLanded("the transaction did not reach a ledger in time, and now it never will", undefined, hash);
    }
    if (now > lastValid + UNKNOWN_AFTER_SECS) {
      throw new NotKnown(hash);
    }
    await sleep(LOOK_WAIT_MS);
  }
}

function failure(seen: rpc.Api.GetFailedTransactionResponse, hash: string): TxError {
  return new FailedInLedger(
    `the transaction failed on the network: ${resultText(seen.resultXdr)}`,
    firstContractError(rpc.inspectDiagnosticEvents(seen)),
    hash,
  );
}

/** True when a permission is for this very call, not for another one that happens along the way. */
export function rootIsCall(entry: xdr.SorobanAuthorizationEntry, call: xdr.HostFunction): boolean {
  const root = entry.rootInvocation.function;
  if (call.type === "hostFunctionTypeInvokeContract" && root.type === "sorobanAuthorizedFunctionTypeContractFn") {
    return root.contractFn.equals(call.invokeContract);
  }
  if (
    call.type === "hostFunctionTypeCreateContractV2" &&
    root.type === "sorobanAuthorizedFunctionTypeCreateContractV2HostFn"
  ) {
    return root.createContractV2HostFn.equals(call.createContractV2);
  }
  return false;
}

function contractErrorCode(text: string): number | undefined {
  const match = /Error\(Contract, #(\d+)\)/.exec(text);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function saysUnauthorized(events: { topics: unknown[]; data: unknown }[]): boolean {
  return events.some((event) =>
    [...event.topics, event.data].some(
      (value) => typeof value === "object" && value !== null && "errorType" in value && value.errorType === "sceAuth",
    ),
  );
}

function firstContractError(events: { topics: unknown[]; data: unknown }[]): number | undefined {
  for (const event of events) {
    for (const value of [...event.topics, event.data]) {
      if (
        typeof value === "object" &&
        value !== null &&
        "type" in value &&
        value.type === "contract" &&
        "code" in value &&
        typeof value.code === "number"
      ) {
        return value.code;
      }
    }
  }
  return undefined;
}

function resultText(result: xdr.TransactionResult | undefined): string {
  if (result === undefined) return "no result given";
  const outcome = result.result;
  if (outcome.type === "txFailed") return `txFailed ${JSON.stringify(outcome.toJson()).slice(0, 400)}`;
  return outcome.type;
}
