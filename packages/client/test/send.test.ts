/**
 * What the client reports when the public server is slow, silent or
 * contradicts itself. The network and the clock are faked, so every case is
 * exact and minutes pass in no time.
 *
 * Not covered here: contract calls (simulation and signatures), which the
 * scripts run against the real test network.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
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
/** When the transaction under test is built. It can land for 120 seconds after that. */
const BUILT_AT = 1_800_000_000;
const VALID_SECS = 120;

/** Not in a ledger yet, `secondsLeft` before the transaction can no longer land. */
const waiting = (secondsLeft: number): Answer => () => ({ status: "NOT_FOUND", latestLedgerCloseTime: BUILT_AT + VALID_SECS - secondsLeft });
const noCloseTime: Answer = () => ({ status: "NOT_FOUND" });

/** A server that gives the listed answers in order and repeats the last one. */
function network(sends: Answer[], looks: Answer[]): { net: Network; count: { sends: number; looks: number } } {
  const count = { sends: 0, looks: 0 };
  const next = (answers: Answer[], turn: number): unknown => (answers[turn] ?? answers.at(-1))?.();
  const server = {
    getAccount: async (id: string) => new Account(id, "1"),
    sendTransaction: async () => next(sends, count.sends++),
    getTransaction: async () => next(looks, count.looks++),
  };
  return { net: { server: server as unknown as rpc.Server, passphrase: TESTNET_PASSPHRASE, friendbotUrl: "" }, count };
}

type Outcome = { ledger?: number; error?: TxError; seconds: number };

/** Sends one transaction and lets a second pass whenever the client waits, for ten minutes at most. */
async function run(t: TestContext, net: Network): Promise<Outcome> {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: BUILT_AT * 1_000 });
  let outcome: Omit<Outcome, "seconds"> | undefined;
  sendClassic(net, Operation.bumpSequence({ bumpTo: "1" }), Keypair.random()).then(
    ({ ledger }) => (outcome = { ledger }),
    (error: unknown) => {
      assert.ok(error instanceof TxError, String(error));
      outcome = { error };
    },
  );
  for (let second = 0; second <= 600; second += 1) {
    await new Promise((next) => setImmediate(next));
    if (outcome !== undefined) return { ...outcome, seconds: Date.now() / 1_000 - BUILT_AT };
    t.mock.timers.tick(1_000);
  }
  assert.fail("still waiting after ten minutes");
}

test("a transaction that landed is a success, even when its first answer was lost and the second send is refused", async (t) => {
  const { net, count } = network([lost, badSequence], [landed]);
  assert.equal((await run(t, net)).ledger, 7);
  assert.equal(count.sends, 2);
});

test("a transaction that lands late, but while it is still valid, is a success", async (t) => {
  const { net } = network([pending], [...Array.from({ length: 100 }, () => waiting(60)), landed]);
  assert.equal((await run(t, net)).ledger, 7);
});

test("a transaction is called lost only once it can no longer land", async (t) => {
  const { net } = network([pending], [waiting(30), waiting(-5)]);
  const { error, seconds } = await run(t, net);
  assert.match(error?.message ?? "", /never will/);
  assert.match(error?.hash ?? "", /^[0-9a-f]{64}$/);
  assert.ok(seconds > VALID_SECS, `gave up after ${seconds} s`);
});

test("a server whose clock runs ahead cannot call a live transaction lost", async (t) => {
  const { net } = network([pending], [...Array.from({ length: 20 }, () => waiting(-500)), landed]);
  assert.equal((await run(t, net)).ledger, 7);
});

test("failed looks do not end the wait", async (t) => {
  const { net } = network([pending], [...Array.from({ length: 30 }, () => lost), landed]);
  assert.equal((await run(t, net)).ledger, 7);
});

for (const [name, look] of [
  ["never tells the time", noCloseTime],
  ["is stuck in the past", waiting(100)],
  ["never answers", lost],
] as const) {
  test(`with a server that ${name}, the wait ends and says that nobody knows`, async (t) => {
    const { net } = network([pending], [look]);
    const { error, seconds } = await run(t, net);
    assert.match(error?.message ?? "", /not known/);
    assert.match(error?.hash ?? "", /^[0-9a-f]{64}$/);
    assert.ok(seconds > VALID_SECS && seconds < VALID_SECS + 90, `ended after ${seconds} s`);
  });
}

test("a plain refusal is reported at once, without looking for the transaction", async (t) => {
  const { net, count } = network([badSequence], [landed]);
  const { error, seconds } = await run(t, net);
  assert.match(error?.message ?? "", /refused/);
  assert.equal(count.looks, 0);
  assert.equal(seconds, 0);
});

test("a failure in the ledger is a failure, even when the send was never answered", async (t) => {
  const { net } = network([lost, badSequence], [failed]);
  assert.match((await run(t, net)).error?.message ?? "", /failed on the network/);
});

test("when no send is ever answered, the ledger still decides", async (t) => {
  const { net } = network([lost], [landed]);
  assert.equal((await run(t, net)).ledger, 7);
});
