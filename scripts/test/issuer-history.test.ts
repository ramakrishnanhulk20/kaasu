/**
 * What the deployment check says about an issuer's life before its lock. The
 * archive is faked, the transactions in it are real ones, unsigned.
 *
 * Not covered here: whether the real archive keeps every transaction. It is
 * the network's public record, and this check trusts it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { Account, Address, Asset, Keypair, Memo, MuxedAccount, Operation, StrKey, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { rpc } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "../../packages/client/src/network.ts";
import type { Network } from "../../packages/client/src/network.ts";
import { historyLine } from "../issuer-history.ts";
import type { Archived } from "../issuer-history.ts";

const net: Network = { server: {} as rpc.Server, passphrase: TESTNET_PASSPHRASE, friendbotUrl: "" };
const issuer = Keypair.random().publicKey();
const stranger = Keypair.random().publicKey();
const asset = { code: "TESTGOLD", issuer };
const TOKEN = new Asset(asset.code, issuer);
const token = TOKEN.contractId(TESTNET_PASSPHRASE);
const desk = StrKey.encodeContract(new Uint8Array(32).fill(7));
const who = (a: string): xdr.ScVal => Address.fromString(a).toScVal();
const amount = nativeToScVal(1n, { type: "i128" });

type Entry = Archived & { source: string };
let order = 0;
/** One transaction in `ledger`. Those of one ledger keep the order in which they are written here. */
function at(ledger: number, source: string, ...ops: xdr.Operation[]): Entry {
  const builder = new TransactionBuilder(new Account(source, "1"), { fee: "100", networkPassphrase: TESTNET_PASSPHRASE });
  for (const op of ops) builder.addOperation(op);
  return { paging_token: ((BigInt(ledger) << 32n) + BigInt((order += 1)) * 4096n).toString(), envelope_xdr: builder.setTimeout(100).build().toXDR(), source };
}
const callToken = (name: string, args: xdr.ScVal[], auth?: xdr.SorobanAuthorizationEntry[]): xdr.Operation => Operation.invokeContractFunction({ contract: token, function: name, args, ...(auth && { auth }) });
const pays = (from: string, to: string, what = Asset.native()): xdr.Operation => Operation.payment({ source: from, destination: to, asset: what, amount: "1" });
const lock = (more: object = {}): xdr.Operation => Operation.setOptions({ masterWeight: 0, ...more });
const permission = (address: string, call: xdr.SorobanAuthorizedInvocation): xdr.SorobanAuthorizationEntry =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({ address: Address.fromString(address).toScAddress(), nonce: 1n, signatureExpirationLedger: 9, signature: xdr.ScVal.scvVoid() }),
    ),
    rootInvocation: call,
  });
const invocation = (name: string, args: xdr.ScVal[], inner: xdr.SorobanAuthorizedInvocation[] = []): xdr.SorobanAuthorizedInvocation =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: Address.fromString(token).toScAddress(), functionName: name, args }),
    ),
    subInvocations: inner,
  });

/** The same account, written with a number behind it. The network treats both alike. */
const otherSpelling = new MuxedAccount(new Account(issuer, "0"), "1").accountId();

const born = at(100, stranger, Operation.createAccount({ destination: issuer, startingBalance: "10" }));
const tokenMade = at(101, issuer, Operation.createStellarAssetContract({ asset: TOKEN }));
const handedOver = at(103, issuer, callToken("set_admin", [who(desk)]));
const locked = at(105, issuer, lock());
const strangersLock: Entry = {
  paging_token: ((105n << 32n) + 4096n).toString(),
  envelope_xdr: new TransactionBuilder(new Account(stranger, "1"), { fee: "100", networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(lock())
    .addMemo(Memo.hash(Buffer.from(StrKey.decodeEd25519PublicKey(issuer)).toString("hex")))
    .setTimeout(100)
    .build()
    .toXDR(),
  source: stranger,
};
const clean = [born, tokenMade, handedOver, locked];

/** An archive that holds these transactions and hands them out `size` at a time. */
function archive(t: TestContext, entries: Entry[], size = 200): void {
  const all = [...entries].sort((a, b) => (BigInt(a.paging_token) < BigInt(b.paging_token) ? -1 : 1));
  t.mock.method(globalThis, "fetch", async (address: string) => {
    const { pathname, searchParams } = new URL(address);
    const after = BigInt(searchParams.get("cursor") ?? 0);
    // The archive lists under an account only what it knows to touch it, which leaves permissions out.
    const listed = pathname.startsWith("/accounts/") ? all.filter((entry) => entry.source === issuer || entry === born) : all;
    return Response.json({ _embedded: { records: listed.filter((entry) => BigInt(entry.paging_token) > after).slice(0, size) } });
  });
}
const passes = async (): Promise<boolean> => (await historyLine(net, "gold", asset, desk)).ok;

test("an issuer that was set up, handed over and locked passes, on a busy network too", async (t) => {
  const crowd = Array.from({ length: 30 }, (_, i) => at(100 + (i % 6), stranger, pays(stranger, Keypair.random().publicKey())));
  archive(t, [...clean, ...crowd], 7);
  assert.equal(await passes(), true);
});

test("what strangers do after the lock changes nothing", async (t) => {
  archive(t, [...clean, at(106, stranger, pays(stranger, issuer)), at(107, stranger, callToken("mint", [who(stranger), amount]))]);
  assert.equal(await passes(), true);
});

const newContract = (auth: xdr.SorobanAuthorizationEntry[]): xdr.Operation =>
  Operation.createCustomContract({ address: Address.fromString(issuer), wasmHash: new Uint8Array(32).fill(3), salt: new Uint8Array(32).fill(4), auth });
const approve = [who(issuer), who(stranger), amount, nativeToScVal(9, { type: "u32" })];
for (const [what, tricks] of [
  ["pays out tokens itself", [at(104, issuer, pays(issuer, stranger, TOKEN))]],
  ["creates tokens in a call of its own", [at(102, issuer, callToken("mint", [who(stranger), amount]))]],
  ["only signs, inside a stranger's transaction", [at(102, stranger, callToken("mint", [who(stranger), amount], [permission(issuer, invocation("mint", [who(stranger), amount]))]))]],
  ["gives somebody leave to create tokens later", [at(104, issuer, callToken("approve", approve))]],
  ["gives that leave inside a stranger's transaction", [at(104, stranger, callToken("anything", [], [permission(issuer, invocation("approve", approve))]))]],
  ["lets new code act in its name", [at(104, issuer, callToken("set_admin", [who(desk)], [permission(issuer, invocation("set_admin", [who(desk)], [invocation("approve", approve)]))]))]],
  ["hands the token to a friend first, who can make tokens and pass it on", [at(102, issuer, callToken("set_admin", [who(stranger)]))]],
  ["calls the right function on another contract", [at(104, issuer, Operation.invokeContractFunction({ contract: desk, function: "set_admin", args: [who(desk)] }))]],
  ["lets a contract use its name while that contract is being created", [at(104, issuer, newContract([permission(issuer, invocation("approve", approve))]))]],
  ["adds a second permission to the handover", [at(104, issuer, callToken("set_admin", [who(desk)], [permission(issuer, invocation("set_admin", [who(desk)])), permission(issuer, invocation("approve", approve))]))]],
  ["gives somebody a second key", [at(104, issuer, Operation.setOptions({ signer: { ed25519PublicKey: stranger, weight: 1 } }))]],
  ["is made to pay by an operation in a stranger's transaction", [at(104, stranger, pays(issuer, stranger, TOKEN))]],
  ["locks somebody else's account and calls that its lock", [at(104, issuer, lock({ source: stranger })), at(105, issuer, callToken("mint", [who(stranger), amount]))]],
  ["locks itself under the other spelling of its address", [at(104, stranger, lock({ source: otherSpelling }))]],
  ["offers tokens for sale", [at(104, issuer, Operation.manageSellOffer({ selling: TOKEN, buying: Asset.native(), amount: "5", price: "1" }))]],
] as [string, Entry[]][]) {
  test(`it fails when the issuer ${what}`, async (t) => {
    archive(t, [...clean, ...tricks]);
    assert.equal(await passes(), false);
  });
}

for (const [what, lastSteps] of [
  ["names a second key", [at(105, issuer, lock({ signer: { ed25519PublicKey: stranger, weight: 1 } }))]],
  ["is followed by a payment in the same transaction", [at(105, issuer, lock(), pays(issuer, stranger, TOKEN))]],
  ["is followed by a payment in the same ledger", [at(105, issuer, lock()), at(105, issuer, pays(issuer, stranger, TOKEN))]],
  ["never came", []],
  ["only lowered the weight of its key", [at(105, issuer, Operation.setOptions({ masterWeight: 1 }))]],
  ["was a stranger's own, with the issuer's key in its memo", [strangersLock]],
  ["only changed something else", [at(105, issuer, Operation.setOptions({ homeDomain: "example.org" }))]],
] as [string, Entry[]][]) {
  test(`it fails when the lock ${what}`, async (t) => {
    archive(t, [born, tokenMade, handedOver, ...lastSteps]);
    assert.equal(await passes(), false);
  });
}

for (const [what, second] of [
  ["pays out its tokens", pays(issuer, stranger, TOKEN)],
  ["pays them out under the other spelling of its address", pays(otherSpelling, stranger, TOKEN)],
  ["gives somebody a key", Operation.setOptions({ source: otherSpelling, signer: { ed25519PublicKey: stranger, weight: 1 } })],
] as [string, xdr.Operation][]) {
  test(`it fails when the transaction that creates the issuer also ${what}`, async (t) => {
    const birthday = at(100, stranger, Operation.createAccount({ destination: issuer, startingBalance: "10" }), second);
    archive(t, [{ ...birthday, source: issuer }, tokenMade, handedOver, locked]);
    assert.equal(await passes(), false);
  });
}

test("it fails when the issuer's birth is gone from the archive", async (t) => {
  archive(t, [tokenMade, handedOver, locked]);
  assert.equal(await passes(), false);
});

test("it fails when the archive does not answer, or knows nothing", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  assert.equal(await passes(), false);
  t.mock.restoreAll();
  archive(t, []);
  assert.equal(await passes(), false);
});
