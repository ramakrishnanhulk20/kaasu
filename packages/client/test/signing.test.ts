/**
 * What the client agrees to sign, what it asks before paying, and what it
 * offers when the network is busy. The network and the clock are faked.
 *
 * Not covered here: whether the listed inner calls are the ones the contracts
 * really make. Every script checks that on the real test network, because a
 * list that is wrong there stops the call.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { Account, Address, Keypair, Operation, SorobanDataBuilder, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { Transaction, rpc } from "@stellar/stellar-sdk";
import { leave, pay } from "../src/kaasu.ts";
import type { Contracts } from "../src/kaasu.ts";
import { TESTNET_PASSPHRASE } from "../src/network.ts";
import type { Network } from "../src/network.ts";
import { FeeTooHigh, TxError, asksOnlyFor } from "../src/send.ts";
import type { Call } from "../src/send.ts";

const contract = (n: number): string => StrKey.encodeContract(new Uint8Array(32).fill(n));
const contracts: Contracts = { plan: contract(1), goldDesk: contract(2), faucet: contract(3), usd: contract(4), gold: contract(5), goldPrice: contract(6) };
const family = Keypair.random();
const who = family.publicKey();
const thief = Keypair.random().publicKey();
const HUNDRED = 1_000_000_000n;

const address = (value: string): xdr.ScVal => Address.fromString(value).toScVal();
const i128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "i128" });
const u32 = (value: number): xdr.ScVal => nativeToScVal(value, { type: "u32" });

const transfer = (to: string, amount: bigint, token = contracts.usd): Call => ({ contract: token, method: "transfer", args: [address(who), address(to), i128(amount)] });
const buy = (inner: Call[]): Call => ({ contract: contracts.goldDesk, method: "buy", args: [address(who), i128(HUNDRED), i128(1n), address(contracts.plan)], inner });
const trust: Call = { contract: contracts.gold, method: "trust", args: [address(who)], optional: true };

/** The same call as the network would report it in a signature request. */
function reported(call: Call): xdr.SorobanAuthorizedInvocation {
  const { body } = Operation.invokeContractFunction({ contract: call.contract, function: call.method, args: call.args });
  assert.ok(body.type === "invokeHostFunction" && body.invokeHostFunctionOp.hostFunction.type === "hostFunctionTypeInvokeContract");
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(body.invokeHostFunctionOp.hostFunction.invokeContract),
    subInvocations: (call.inner ?? []).map(reported),
  });
}

const agreed = [buy([transfer(contracts.goldDesk, HUNDRED)])];

test("the agreed calls are accepted", () => {
  assert.ok(asksOnlyFor(agreed.map(reported), agreed));
  assert.ok(asksOnlyFor([], []));
});

test("an optional call may be there or not, and only once", () => {
  assert.ok(asksOnlyFor([], [trust]));
  assert.ok(asksOnlyFor([reported(trust)], [trust]));
  assert.ok(!asksOnlyFor([reported(trust), reported(trust)], [trust]));
});

for (const [what, asked] of [
  ["one more transfer beside the agreed one", [buy([transfer(contracts.goldDesk, HUNDRED), transfer(thief, 1n)])]],
  ["one more transfer before the agreed one", [buy([transfer(thief, 1n), transfer(contracts.goldDesk, HUNDRED)])]],
  ["one more call beside the sale", [...agreed, transfer(thief, 1n)]],
  ["a call hidden under the transfer", [buy([{ ...transfer(contracts.goldDesk, HUNDRED), inner: [transfer(thief, 1n)] }])]],
  ["one unit more than agreed", [buy([transfer(contracts.goldDesk, HUNDRED + 1n)])]],
  ["another receiver", [buy([transfer(thief, HUNDRED)])]],
  ["another token", [buy([transfer(contracts.goldDesk, HUNDRED, contracts.gold)])]],
  ["another function", [buy([{ ...transfer(contracts.goldDesk, HUNDRED), method: "approve" }])]],
  ["the sale without its transfer", [buy([])]],
  ["nothing at all", []],
] as [string, Call[]][]) {
  test(`refused: ${what}`, () => assert.ok(!asksOnlyFor(asked.map(reported), agreed)));
}

type Faked = { net: Network; sent: { fee: bigint; signedCalls: number; number: string }[]; chain: { number: string; answer: (sends: number) => unknown; onSimulate: () => unknown; credentials: xdr.SorobanCredentials } };

/** A server that asks the family for \`asked\` inside \`root\`, charges \`fee\`, and answers looks from \`looks\`. */
function network(root: Call, fee: bigint, looks: ((sends: number) => unknown)[] = [() => ({ status: "SUCCESS", ledger: 7, createdAt: 1 })]): Faked {
  const sent: Faked["sent"] = [];
  const chain: Faked["chain"] = { number: "1", answer: () => ({ status: "PENDING" }), onSimulate: () => undefined, credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount() };
  let look = 0;
  const server = {
    getAccount: async (id: string) => new Account(id, chain.number),
    simulateTransaction: async () => chain.onSimulate() ?? ({
      _parsed: true,
      latestLedger: 100,
      minResourceFee: fee.toString(),
      transactionData: new SorobanDataBuilder().setResourceFee(fee.toString()),
      events: [],
      result: {
        auth: [new xdr.SorobanAuthorizationEntry({ credentials: chain.credentials, rootInvocation: reported(root) })],
        retval: i128(5n),
      },
    }),
    sendTransaction: async (tx: Transaction) => {
      const [op] = tx.operations;
      sent.push({ fee: BigInt(tx.fee), signedCalls: op?.type === "invokeHostFunction" ? (op.auth ?? []).length : 0, number: tx.sequence });
      return chain.answer(sent.length);
    },
    getTransaction: async () => (looks[look++] ?? looks.at(-1))?.(sent.length),
  };
  return { net: { server: server as unknown as rpc.Server, passphrase: TESTNET_PASSPHRASE, friendbotUrl: "" }, sent, chain };
}

const payment = (inner: Call[]): Call => ({ contract: contracts.plan, method: "pay", args: [address(who), u32(1), u32(2), i128(1n)], inner });
const leaving = (inner: Call[]): Call => ({ contract: contracts.plan, method: "leave", args: [address(who), u32(1)], inner });

test("a payment signs the sale and its one transfer", async () => {
  const { net, sent } = network(payment(agreed), 1_000n);
  await pay(net, contracts, family, 1, 2, HUNDRED, 1n).catch((error: unknown) => assert.match(String(error), /pay result/));
  assert.equal(sent.length, 1);
});

test("a changed oracle that asks for the family's other money gets nothing signed", async () => {
  const { net, sent } = network(payment([buy([transfer(contracts.goldDesk, HUNDRED), transfer(thief, 9_000n)])]), 1_000n);
  await assert.rejects(pay(net, contracts, family, 1, 2, HUNDRED, 1n), /not agreed to; nothing was signed/);
  assert.equal(sent.length, 0);
});

test("a payment for another amount than the family saw is not signed", async () => {
  const { net, sent } = network(payment(agreed), 1_000n);
  await assert.rejects(pay(net, contracts, family, 1, 2, HUNDRED - 1n, 1n), /not agreed to; nothing was signed/);
  assert.equal(sent.length, 0);
});

test("leaving may open the gold line and nothing else", async () => {
  const fine = network(leaving([trust]), 1_000n);
  await leave(fine.net, contracts, family, 1).catch((error: unknown) => assert.match(String(error), /leave result/));
  assert.equal(fine.sent.length, 1);
  const greedy = network(leaving([trust, transfer(thief, 1n, contracts.gold)]), 1_000n);
  await assert.rejects(leave(greedy.net, contracts, family, 1), /nothing was signed/);
  assert.equal(greedy.sent.length, 0);
});

test("a high fee is named and nothing is sent, and it goes through once a person agreed", async () => {
  const { net, sent } = network(leaving([]), 451_000_000n);
  const error = await leave(net, contracts, family, 1).then(() => assert.fail("sent"), (e: unknown) => e);
  assert.ok(error instanceof FeeTooHigh);
  assert.ok(error.fee >= 451_000_000n);
  assert.match(error.message, /45\.\d\d XLM/);
  assert.equal(sent.length, 0);
  await leave(net, contracts, family, 1, { feeCap: error.fee + 1n }).catch((e: unknown) => assert.match(String(e), /leave result/));
  assert.equal(sent.length, 1);
});

const BUILT_AT = 1_800_000_000;
async function whileTheClockRuns(t: TestContext, work: () => Promise<unknown>): Promise<unknown> {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BUILT_AT * 1_000 });
  let over: { error?: unknown } | undefined;
  work().then(() => (over = {}), (error: unknown) => (over = { error }));
  for (let second = 0; second <= 900 && over === undefined; second += 1) {
    await new Promise((next) => setImmediate(next));
    t.mock.timers.tick(1_000);
  }
  assert.ok(over !== undefined, "still waiting");
  return over.error;
}
const crowdedOut = () => ({ status: "NOT_FOUND", latestLedger: 1_000, latestLedgerCloseTime: Date.now() / 1_000 });

test("a call that was crowded out is sent once more with a ten times higher offer", async (t) => {
  const { net, sent } = network(leaving([]), 1_000n, [(sends) => (sends < 2 ? crowdedOut() : { status: "SUCCESS", ledger: 7, createdAt: 1 })]);
  await whileTheClockRuns(t, () => leave(net, contracts, family, 1));
  assert.equal(sent.length, 2);
  assert.ok((sent[1]?.fee ?? 0n) - (sent[0]?.fee ?? 0n) === 9_000_000n, JSON.stringify(sent, (_k, v) => String(v)));
});

test("a call whose fate is not known is never sent a second time", async (t) => {
  const { net, sent } = network(leaving([]), 1_000n, [() => ({ status: "NOT_FOUND" })]);
  const error = await whileTheClockRuns(t, () => leave(net, contracts, family, 1));
  assert.ok(error instanceof TxError && /not known/.test(error.message), String(error));
  assert.equal(sent.length, 1);
});

test("both tries carry the same account number, so the network can take only one of them", async (t) => {
  const { net, sent } = network(leaving([]), 1_000n, [(sends) => (sends < 2 ? crowdedOut() : { status: "SUCCESS", ledger: 7, createdAt: 1 })]);
  await whileTheClockRuns(t, () => leave(net, contracts, family, 1));
  assert.deepEqual(sent.map(({ number }) => number), ["2", "2"]);
});

test("when the account's number has moved, the first may have landed after all, so nothing is sent again", async (t) => {
  const { net, sent, chain } = network(leaving([]), 1_000n, [() => ((chain.number = "2"), crowdedOut())]);
  const error = await whileTheClockRuns(t, () => leave(net, contracts, family, 1));
  assert.ok(error instanceof TxError && /not known/.test(error.message) && error.hash !== undefined, String(error));
  assert.equal(sent.length, 1);
});

test("when only the second send finds the number used, the answer is that nobody knows, not that it was refused", async (t) => {
  const { net, sent, chain } = network(leaving([]), 1_000n, [crowdedOut]);
  chain.answer = (sends) => (sends < 2 ? { status: "PENDING" } : { status: "ERROR", errorResult: { result: { type: "txBadSeq" } } });
  const error = await whileTheClockRuns(t, () => leave(net, contracts, family, 1));
  assert.ok(error instanceof TxError && /not known/.test(error.message), String(error));
  assert.equal(sent.length, 2);
});

test("a full queue gets the higher offer before the client gives up", async (t) => {
  const { net, sent, chain } = network(leaving([]), 1_000n);
  chain.answer = () => ({ status: (sent.at(-1)?.fee ?? 0n) > 10_000_000n ? "PENDING" : "TRY_AGAIN_LATER" });
  const error = await whileTheClockRuns(t, () => leave(net, contracts, family, 1));
  assert.ok(error === undefined || /leave result/.test(String(error)), String(error));
  assert.ok((sent.at(-1)?.fee ?? 0n) > 10_000_000n);
});

test("a queue that stays full is reported as too busy", async (t) => {
  const { net, chain } = network(leaving([]), 1_000n);
  chain.answer = () => ({ status: "TRY_AGAIN_LATER" });
  assert.match(String(await whileTheClockRuns(t, () => leave(net, contracts, family, 1))), /too busy/);
});

test("the sender never signs a loose permission, only its own transaction", async () => {
  const { net, sent, chain } = network(leaving([]), 1_000n);
  chain.credentials = xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({ address: Address.fromString(who).toScAddress(), nonce: 1n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() }),
  );
  await assert.rejects(leave(net, contracts, family, 1), /nothing was signed/);
  assert.equal(sent.length, 0);
});

test("when the first lands while the second is being prepared, the contract's refusal of the second is not reported", async (t) => {
  const { net, sent, chain } = network(leaving([]), 1_000n, [crowdedOut]);
  chain.onSimulate = () => {
    if (sent.length === 0) return undefined;
    chain.number = "2";
    return { _parsed: true, latestLedger: 100, events: [], error: "HostError: Error(Contract, #302)" };
  };
  const error = await whileTheClockRuns(t, () => leave(net, contracts, family, 1));
  assert.ok(error instanceof TxError && /not known/.test(error.message) && error.code === undefined, String(error));
  assert.equal(sent.length, 1);
});

test("a second try that fails in a ledger is a failure, although it used up the number", async (t) => {
  const { net, sent, chain } = network(leaving([]), 1_000n, [
    (sends) => (sends < 2 ? crowdedOut() : ((chain.number = "2"), { status: "FAILED", ledger: 7, createdAt: 1 })),
  ]);
  const error = await whileTheClockRuns(t, () => leave(net, contracts, family, 1));
  assert.match(String(error), /failed on the network/);
  assert.equal(sent.length, 2);
});
