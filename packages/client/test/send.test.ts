/**
 * What the client reports when the public server is slow, silent or
 * contradicts itself. The network itself is faked, so every case is exact.
 *
 * Not covered here: contract calls (simulation and signatures), which the
 * scripts run against the real test network.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Keypair, Operation } from "@stellar/stellar-sdk";
import type { rpc } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "../src/network.ts";
import type { Network } from "../src/network.ts";
import { TxError, sendClassic } from "../src/send.ts";

type Answer = () => unknown;

const pending: Answer = () => ({ status: "PENDING" });
const lost: Answer = () => {
  throw { code: -32603, message: "no answer" };
};
const badSequence: Answer = () => ({ status: "ERROR" });
const landed: Answer = () => ({ status: "SUCCESS", ledger: 7, createdAt: 1_000 });
const failed: Answer = () => ({ status: "FAILED", ledger: 7, createdAt: 1_000 });
/** When the transaction under test was built. It can land for 120 seconds after that. */
let builtAt = 0;

/** Not in a ledger yet, `secondsLeft` before the transaction can no longer land. */
const waiting = (secondsLeft: number): Answer => () => ({ status: "NOT_FOUND", latestLedgerCloseTime: builtAt + 120 - secondsLeft });

/** A server that gives the listed answers in order and repeats the last one. */
function network(sends: Answer[], looks: Answer[]): { net: Network; count: { sends: number; looks: number } } {
  const count = { sends: 0, looks: 0 };
  builtAt = Math.floor(Date.now() / 1_000);
  const next = (answers: Answer[], turn: number): unknown => (answers[turn] ?? answers.at(-1))?.();
  const server = {
    getAccount: async (id: string) => new Account(id, "1"),
    sendTransaction: async () => next(sends, count.sends++),
    getTransaction: async () => next(looks, count.looks++),
  };
  return { net: { server: server as unknown as rpc.Server, passphrase: TESTNET_PASSPHRASE, friendbotUrl: "" }, count };
}

const run = (net: Network) => sendClassic(net, Operation.bumpSequence({ bumpTo: "1" }), Keypair.random());

test("a transaction that landed is a success, even when its first answer was lost and the second send is refused", async () => {
  const { net, count } = network([lost, badSequence], [landed]);
  assert.equal((await run(net)).ledger, 7);
  assert.equal(count.sends, 2);
});

test("a transaction that lands late, but while it is still valid, is a success", async () => {
  const { net } = network([pending], [waiting(50), waiting(20), waiting(5), landed]);
  assert.equal((await run(net)).ledger, 7);
});

test("a transaction is called lost only once it can no longer land", async () => {
  const { net, count } = network([pending], [waiting(30), waiting(5), waiting(-5)]);
  await assert.rejects(run(net), (error) => error instanceof TxError && /never will/.test(error.message));
  assert.equal(count.looks, 3);
});

test("a plain refusal is reported at once, without looking for the transaction", async () => {
  const { net, count } = network([badSequence], [landed]);
  await assert.rejects(run(net), (error) => error instanceof TxError && /refused/.test(error.message));
  assert.equal(count.looks, 0);
});

test("a failure in the ledger is a failure, even when the send was never answered", async () => {
  const { net } = network([lost, badSequence], [failed]);
  await assert.rejects(run(net), (error) => error instanceof TxError && /failed on the network/.test(error.message));
});

test("when no send is ever answered, the ledger still decides", async () => {
  const { net } = network([lost], [landed]);
  assert.equal((await run(net)).ledger, 7);
});
