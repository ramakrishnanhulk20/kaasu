/**
 * The keep-awake script must not report success while something is asleep.
 * The server is faked. The real one is used by every deploy.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { rpc, xdr } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "../../packages/client/src/network.ts";
import { keepAlive } from "../keep-alive.ts";

const contract = (n: number): string => StrKey.encodeContract(new Uint8Array(32).fill(n));
const record = {
  contracts: { plan: contract(1), goldDesk: contract(2), faucet: contract(3), usd: contract(4), gold: contract(5), goldPrice: contract(6) },
  wasm: { plan: "11".repeat(32), goldDesk: "22".repeat(32), faucet: "33".repeat(32), goldPrice: "44".repeat(32) },
};
const NOW = 1_000_000;

/** Answers the first question with what `life` says about each entry, then stops the script. */
function server(life: (key: xdr.LedgerKey, index: number) => number | undefined): { server: rpc.Server; passphrase: string; friendbotUrl: string } {
  let asked = 0;
  const getLedgerEntries = async (...keys: xdr.LedgerKey[]): Promise<unknown> => {
    if (asked++ > 0) throw new Error("went on to extend");
    return { latestLedger: NOW, entries: keys.flatMap((key, i) => (life(key, i) === undefined ? [] : [{ key, liveUntilLedgerSeq: life(key, i) }])) };
  };
  return { server: { getLedgerEntries } as unknown as rpc.Server, passphrase: TESTNET_PASSPHRASE, friendbotUrl: "" };
}
const awake = NOW + 500_000;
/** The plan's gold balance comes right after the six contracts. */
const BALANCE = 6;

test("everything awake goes on, and so does a plan that has never held gold", async () => {
  await assert.rejects(keepAlive(server(() => awake), record, Keypair.random()), /went on to extend/);
  await assert.rejects(keepAlive(server((_, i) => (i === BALANCE ? undefined : awake)), record, Keypair.random()), /went on to extend/);
});

test("a missing contract or code is named, never passed over", async () => {
  for (const gone of [0, 3, 5, 7, 10]) {
    await assert.rejects(keepAlive(server((_, i) => (i === gone ? undefined : awake)), record, Keypair.random()), /asleep or missing/);
  }
});

test("an entry whose life has run out counts as asleep, the gold balance included", async () => {
  for (const asleep of [0, 3, BALANCE, 10]) {
    await assert.rejects(keepAlive(server((_, i) => (i === asleep ? NOW - 1 : awake)), record, Keypair.random()), /asleep or missing/);
  }
});
