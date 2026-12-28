/**
 * How the practice engine keeps its one storage entry: a round trip, damaged
 * keys and damaged rows, an entry from other contracts, a storage that
 * throws, two tabs sharing one storage, and that a failed request for a fresh
 * gold price never stops a step. The network is switched off, so every call
 * that would reach it fails at once, except where a few reads of the test
 * network are faked. After each case the whole state, every failure message
 * and its plain words are searched for the secret keys.
 *
 * Not covered here: sending to the network, such as what the plan contract
 * answers to each action, and the browser's own storage events, which the
 * two-tab run in a real browser shows.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Address, Keypair, SorobanDataBuilder, TransactionBuilder, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Transaction } from "@stellar/stellar-sdk";
import { RPC_URL, TESTNET_PASSPHRASE } from "@kaasu/client";
import { deployment } from "../app/_chain/deployment.ts";
import { Practice, STORAGE_KEY, parseStored, storedText } from "../app/_chain/practice.ts";
import type { Stored } from "../app/_chain/practice.ts";
import { wordsFor } from "../app/_chain/words.ts";

const SECRET = /S[A-Z2-7]{55}/;
const UNIT_GRAM = 10_000_000n;
const LINK = `https://stellar.expert/explorer/testnet/tx/${"ab".repeat(32)}`;
const realFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = async () => {
    throw new TypeError("the network is switched off in this test");
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

class Memory {
  items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

const family = Keypair.random();
const shop = Keypair.random();
const whole: Stored = {
  ledger: deployment.ledger,
  family: family.secret(),
  shop: shop.secret(),
  plan: 1,
  payments: [
    { month: 1, grams: 7_123_456n, price: 345_678_901_234_567n, link: LINK },
    { month: 2, grams: 7_000_001n, price: null, link: null },
  ],
  ending: { how: "collected", grams: 14_123_457n, bonus: 7_120_000n, link: LINK },
  starting: null,
};
const raw = JSON.parse(storedText(whole)) as Record<string, unknown>;
const text = (change: Record<string, unknown>): string => JSON.stringify({ ...raw, ...change });

/** Fails when a secret key shows anywhere a screen or a log could reach. */
function assertNoSecret(practice: Practice, secrets: string[]): void {
  const { state } = practice;
  const shown = JSON.stringify(state, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
  const words = state.failure === null ? "" : JSON.stringify(wordsFor(state.failure));
  for (const place of [shown, words, state.failure?.message ?? ""]) {
    assert.doesNotMatch(place, SECRET);
    for (const secret of secrets) assert.ok(!place.includes(secret), "a secret key reached the state or a message");
  }
}

test("an entry comes back exactly as it was written, bigints included", () => {
  const written = storedText(whole);
  const read = parseStored(written);
  assert.deepEqual(read, whole);
  assert.ok(read !== null);
  assert.equal(storedText(read), written);
});

test("keys written before the first network call are read back by a second practice, and never shown", async () => {
  const storage = new Memory();
  const first = new Practice(storage);
  await first.start({ amount: 25, months: 3 });
  const entry = storage.getItem(STORAGE_KEY);
  assert.ok(entry !== null, "the entry is written before the network is reached");
  const stored = parseStored(entry);
  assert.ok(stored !== null && first.state.who !== null);
  assert.equal(Keypair.fromSecret(stored.family).publicKey(), first.state.who.family);
  assert.equal(Keypair.fromSecret(stored.shop).publicKey(), first.state.who.shop);
  assert.equal(first.state.failure?.action, "start");
  assert.equal(first.state.busy, null);

  const second = new Practice(storage);
  await second.open();
  assert.deepEqual(second.state.who, first.state.who);
  assert.equal(second.state.opened, false, "not opened until the network has been read");
  assert.equal(second.state.failure?.action, null);
  for (const practice of [first, second]) assertNoSecret(practice, [stored.family, stored.shop]);
});

test("an entry whose keys cannot be read is thrown away without a word, and the visitor starts fresh", async () => {
  const other = Keypair.random().secret();
  const damaged = [
    `{"ledger":${deployment.ledger},"family":"${family.secret()}","shop":"${shop.secret()}","plan":1,"pay`,
    text({ family: family.publicKey() }),
    text({ shop: family.secret() }),
    text({ family: undefined }),
    "[]",
  ];
  for (const [index, entry] of damaged.entries()) {
    const storage = new Memory();
    storage.setItem(STORAGE_KEY, entry);
    assert.equal(parseStored(entry), null, `entry ${index} should be refused`);
    const practice = new Practice(storage);
    await practice.open();
    assert.equal(practice.state.who, null, `entry ${index} was used`);
    assert.equal(practice.state.opened, true);
    assert.equal(practice.state.failure, null);
    assert.equal(storage.getItem(STORAGE_KEY), null, `entry ${index} was kept`);
    assertNoSecret(practice, [family.secret(), shop.secret(), other]);
  }
});

test("damaged rows, a gap in them or a wrong figure drop the rows and keep the keys and the plan number", async () => {
  const row = (month: unknown, grams: unknown): Record<string, unknown> => ({ month, grams, price: null, link: null });
  // Each case: what it is, the entry, the plan number kept, and whether the rows and the ending survive.
  const cases: [string, string, number | null, boolean, boolean][] = [
    ["rows 1 and 4, from a tab that slept", text({ payments: [row(1, "7123456"), row(4, "7000001")] }), 1, false, true],
    ["a string where a number belongs", text({ payments: [row("1", "7123456")] }), 1, false, true],
    ["grams as a number", text({ payments: [row(1, 7_123_456)] }), 1, false, true],
    ["grams below zero", text({ payments: [row(1, "-7123456")] }), 1, false, true],
    ["a row for month 2 first", text({ payments: [row(2, "7123456")] }), 1, false, true],
    ["an ending with a strange link", text({ ending: { how: "collected", grams: "1", bonus: "0", link: "https://example.com/tx/1" } }), 1, true, false],
    ["a field too many", text({ extra: true }), 1, true, true],
    ["no ending field", text({ ending: undefined }), 1, true, false],
    ["a plan number that is not one", text({ plan: "1" }), null, false, false],
  ];
  for (const [what, entry, plan, rowsKept, endingKept] of cases) {
    const storage = new Memory();
    storage.setItem(STORAGE_KEY, entry);
    const read = parseStored(entry);
    assert.ok(read !== null, `${what}: the keys were thrown away`);
    assert.equal(read.family, family.secret(), what);
    assert.equal(read.plan, plan, what);
    assert.deepEqual(read.ending, endingKept ? whole.ending : null, what);
    assert.deepEqual(read.payments, rowsKept ? whole.payments : [], what);
    const practice = new Practice(storage);
    await practice.open();
    assert.equal(practice.state.who?.family, family.publicKey(), `${what}: the practice was not kept`);
    assert.deepEqual(practice.state.payments, read.payments, what);
    assert.equal(parseStored(storage.getItem(STORAGE_KEY) ?? "")?.shop, shop.secret(), `${what}: the entry was removed`);
    assertNoSecret(practice, [family.secret(), shop.secret()]);
  }
});

test("only a run of rows from month 1 without a gap is ever written", () => {
  const rows = [
    { month: 1, grams: 7_123_456n, price: 345_678_901_234_567n, link: LINK },
    { month: 2, grams: 7_000_001n, price: null, link: null },
    { month: 4, grams: 7_000_002n, price: null, link: LINK },
  ];
  const read = parseStored(storedText({ ...whole, payments: rows, ending: null }));
  assert.deepEqual(read?.payments, rows.slice(0, 2));
  assert.deepEqual(parseStored(storedText({ ...whole, payments: rows.slice(1), ending: null }))?.payments, []);
});

test("an entry made for other contracts is thrown away", async () => {
  const storage = new Memory();
  storage.setItem(STORAGE_KEY, text({ ledger: deployment.ledger + 1 }));
  const practice = new Practice(storage);
  await practice.open();
  assert.equal(practice.state.who, null);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assertNoSecret(practice, [family.secret(), shop.secret()]);
});

test("a storage that throws leaves the practice in memory only", async () => {
  const broken = {
    getItem(): string | null {
      throw new Error("storage is switched off");
    },
    setItem(): void {
      throw new Error("storage is switched off");
    },
    removeItem(): void {
      throw new Error("storage is switched off");
    },
  };
  const practice = new Practice(broken);
  await practice.open();
  assert.equal(practice.state.opened, true);
  assert.equal(practice.state.failure, null);
  await practice.start({ amount: 75, months: 11 });
  assert.ok(practice.state.who !== null, "the keys live on in memory");
  assert.equal(practice.state.failure?.action, "start");
  assertNoSecret(practice, []);
});

test("a fresh gold price is asked for before each step that buys gold, and its failure is left to the contract", async () => {
  const storage = new Memory();
  storage.setItem(STORAGE_KEY, storedText(whole));
  let asked = 0;
  const failing = (() => {
    asked += 1;
    if (asked === 1) throw new Error("no gold price today");
    return Promise.reject(new Error("no gold price today"));
  }) as () => Promise<unknown>;
  const practice = new Practice(storage, failing);
  await practice.open();
  assert.equal(asked, 0, "opening reads, it buys nothing");

  await practice.fundPool(UNIT_GRAM);
  assert.equal(asked, 1);
  assert.equal(practice.state.failure?.action, "fundPool");
  assert.doesNotMatch(practice.state.failure?.message ?? "", /no gold price/, "the step went on to the network");

  await practice.pay({ grams: UNIT_GRAM, price: 1n, timestamp: 1n });
  assert.equal(asked, 2);
  assert.equal(practice.state.failure?.action, "pay");
  assert.doesNotMatch(practice.state.failure?.message ?? "", /no gold price/, "the step went on to the network");
  assertNoSecret(practice, [family.secret(), shop.secret()]);
});

test("forget throws the necklace away in memory and in storage", async () => {
  const storage = new Memory();
  storage.setItem(STORAGE_KEY, storedText(whole));
  const practice = new Practice(storage);
  await practice.open();
  assert.equal(practice.state.who?.family, family.publicKey());
  practice.forget();
  assert.equal(practice.state.who, null);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assertNoSecret(practice, [family.secret(), shop.secret()]);
});

/** The stored entry's two keys as public addresses, or null when there is none. */
function storedWho(storage: Memory): { family: string; shop: string } | null {
  const read = parseStored(storage.getItem(STORAGE_KEY) ?? "");
  return read === null ? null : { family: Keypair.fromSecret(read.family).publicKey(), shop: Keypair.fromSecret(read.shop).publicKey() };
}

test("two tabs open, a starts, then b starts: b takes over a's keys and makes none of its own", async () => {
  const storage = new Memory();
  const a = new Practice(storage);
  const b = new Practice(storage);
  await Promise.all([a.open(), b.open()]);
  await a.start({ amount: 25, months: 3 });
  const keysOfA = storedWho(storage);
  assert.ok(keysOfA !== null && a.state.who !== null);
  await b.start({ amount: 50, months: 6 });
  assert.deepEqual(storedWho(storage), keysOfA, "b replaced a's stored keys");
  assert.deepEqual(b.state.who, keysOfA, "b does not show the stored practice");
  for (const tab of [a, b]) assertNoSecret(tab, []);
});

test("a tab does not run the start of a practice another tab is starting, and only shows it; a start left for two minutes may be carried on", async () => {
  const lately = Date.now() - 5_000;
  const storage = new Memory();
  storage.setItem(STORAGE_KEY, storedText({ ...whole, plan: null, payments: [], ending: null, starting: lately }));
  const b = new Practice(storage);
  await b.open();
  await b.start({ amount: 25, months: 3 });
  assert.equal(parseStored(storage.getItem(STORAGE_KEY) ?? "")?.starting, lately, "b took over a start that another tab is running");
  assert.notEqual(b.state.failure?.action, "start", "b ran the steps of a start that another tab is running");
  assert.equal(b.state.who?.family, family.publicKey());

  storage.setItem(STORAGE_KEY, storedText({ ...whole, plan: null, payments: [], ending: null, starting: Date.now() - 121_000 }));
  const c = new Practice(storage);
  await c.open();
  await c.start({ amount: 25, months: 3 });
  assert.equal(c.state.failure?.action, "start", "a start nobody has written to for two minutes was not carried on");
  assert.equal(parseStored(storage.getItem(STORAGE_KEY) ?? "")?.starting, null, "a finished or failed start leaves no lease behind");
  for (const tab of [b, c]) assertNoSecret(tab, []);
});

test("forget in a tab that holds other keys than the stored ones clears only its own view, and then shows the stored practice", async () => {
  const storage = new Memory();
  const a = new Practice(storage);
  const b = new Practice(storage);
  await Promise.all([a.open(), b.open()]);
  await a.start({ amount: 25, months: 3 });
  const keysOfA = storedWho(storage);
  b.forget();
  assert.deepEqual(storedWho(storage), keysOfA, "forget in b deleted a's keys");
  assert.deepEqual(b.state.who, keysOfA);
  a.forget();
  assert.equal(storage.getItem(STORAGE_KEY), null, "forget in the tab that owns the stored keys throws them away");
});

/** A plan as the plan contract returns it, for the faked network below. */
function planOf(shopAddress: string, paid: number, grams: bigint): xdr.ScVal {
  const u64 = ["symbol", "u64"];
  const i128 = ["symbol", "i128"];
  const terms = nativeToScVal(
    { monthly_usd: 25n * UNIT_GRAM, months: 3, period_secs: 30n, bonus_grams: 1_000_000n },
    { type: { monthly_usd: i128, months: ["symbol", "u32"], period_secs: u64, bonus_grams: i128 } },
  );
  return nativeToScVal(
    { shop: Address.fromString(shopAddress), terms, start: 1n, paid, grams, bonus: 1_000_000n, knocked_at: 0n, answered_at: 0n, open: true },
    { type: { shop: ["symbol", null], terms: ["symbol", null], start: u64, paid: ["symbol", "u32"], grams: i128, bonus: i128, knocked_at: u64, answered_at: u64, open: ["symbol", null] } },
  );
}

/** A ledger header and close record with nothing in them but a number and a close time, as the latest-ledger answer needs. */
function latestLedger(): Record<string, unknown> {
  const zero = Buffer.alloc(32);
  const closeTime = String(Math.floor(Date.now() / 1000));
  const header = new xdr.LedgerHeader({
    ledgerVersion: 25,
    previousLedgerHash: zero,
    scpValue: new xdr.StellarValue({ txSetHash: zero, closeTime: xdr.Uint64.fromString(closeTime), upgrades: [], ext: xdr.StellarValueExt.stellarValueBasic() }),
    txSetResultHash: zero,
    bucketListHash: zero,
    ledgerSeq: 100,
    totalCoins: xdr.Int64.fromString("0"),
    feePool: xdr.Int64.fromString("0"),
    inflationSeq: 0,
    idPool: xdr.Uint64.fromString("0"),
    baseFee: 100,
    baseReserve: 5_000_000,
    maxTxSetSize: 100,
    skipList: [zero, zero, zero, zero],
    ext: xdr.LedgerHeaderExt.v0(),
  });
  const meta = xdr.LedgerCloseMeta.v0(
    new xdr.LedgerCloseMetaV0({
      ledgerHeader: new xdr.LedgerHeaderHistoryEntry({ hash: zero, header, ext: xdr.LedgerHeaderHistoryEntryExt.v0() }),
      txSet: new xdr.TransactionSet({ previousLedgerHash: zero, txs: [] }),
      txProcessing: [],
      upgradesProcessing: [],
      scpInfo: [],
    }),
  );
  return { id: "00", sequence: 100, protocolVersion: "25", closeTime, headerXdr: header.toXDR("base64"), metadataXdr: meta.toXDR("base64") };
}

/**
 * The test network for reads only: the plan of `family` as `plan` says, an
 * empty pool and empty purses. With `asleep`, the plan's record answers as an
 * archived one does. Anything sent is refused.
 */
function readOnlyNetwork(family: string, plan: () => xdr.ScVal, asleep = false): void {
  const transactionData = new SorobanDataBuilder().build().toXDR("base64");
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(RPC_URL)) throw new TypeError(`no fake server at ${url}`);
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: unknown; method: string; params: { transaction: string } };
    const reply = (result: unknown): Response => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "content-type": "application/json" } });
    if (method === "getNetwork") return reply({ passphrase: TESTNET_PASSPHRASE, protocolVersion: 25, friendbotUrl: "https://friendbot.stellar.org/" });
    if (method === "getLatestLedger") return reply(latestLedger());
    if (method !== "simulateTransaction") return reply(undefined);
    const op = (TransactionBuilder.fromXDR(params.transaction, TESTNET_PASSPHRASE) as Transaction).operations[0];
    assert.ok(op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract");
    const name = String(op.func.invokeContract.functionName);
    const owner = op.func.invokeContract.args[0];
    const answer = (retval: xdr.ScVal, extra: Record<string, unknown> = {}): Response =>
      reply({ latestLedger: 100, minResourceFee: "0", transactionData, results: [{ xdr: retval.toXDR("base64"), auth: [] }], events: [], ...extra });
    if (name === "get_plan") {
      if (asleep) return answer(xdr.ScVal.scvVoid(), { restorePreamble: { minResourceFee: "100", transactionData } });
      if (owner === undefined || scValToNative(owner) !== family) return reply({ latestLedger: 100, error: "HostError: Error(Contract, #301)" });
      return answer(plan());
    }
    if (name === "get_shop") {
      const i128 = ["symbol", "i128"];
      return answer(nativeToScVal({ free: 0n, reserved: 0n, owed: 0n, open_plans: 0 }, { type: { free: i128, reserved: i128, owed: i128, open_plans: ["symbol", "u32"] } }));
    }
    if (name === "balance") return answer(nativeToScVal(0n, { type: "i128" }));
    return reply({ latestLedger: 100, error: `${name} is not in this test` });
  };
}

test("a records a payment while b, opened before a started, is idle; then b's start takes over a's paid plan instead of replacing it", async () => {
  const storage = new Memory();
  const b = new Practice(storage);
  await b.open();
  const a = new Practice(storage);
  await a.open();
  await a.start({ amount: 25, months: 3 });
  const keysOfA = storedWho(storage);
  assert.ok(keysOfA !== null);

  readOnlyNetwork(keysOfA.family, () => planOf(keysOfA.shop, 1, 7_123_456n));
  await a.refresh();
  const afterA = parseStored(storage.getItem(STORAGE_KEY) ?? "");
  assert.equal(afterA?.plan, 1);
  assert.deepEqual(afterA?.payments.map((row) => [row.month, row.grams]), [[1, 7_123_456n]]);

  await b.start({ amount: 75, months: 11 });
  assert.deepEqual(storedWho(storage), keysOfA, "b replaced a's keys, and with them a's paid month");
  assert.equal(parseStored(storage.getItem(STORAGE_KEY) ?? "")?.payments.length, 1);
  assert.deepEqual(b.state.who, keysOfA);
  assert.equal(b.state.plan?.paid, 1);
  assert.deepEqual(b.state.payments.map((row) => [row.month, row.grams]), [[1, 7_123_456n]]);
  for (const tab of [a, b]) assertNoSecret(tab, []);
});

test("a month with no row shows as paid with unknown figures", async () => {
  const storage = new Memory();
  storage.setItem(STORAGE_KEY, storedText({ ...whole, payments: whole.payments.slice(0, 1), ending: null }));
  readOnlyNetwork(family.publicKey(), () => planOf(shop.publicKey(), 3, 21_000_000n));
  const practice = new Practice(storage);
  await practice.open();
  assert.deepEqual(
    practice.state.payments.map((row) => [row.month, row.grams]),
    [
      [1, 7_123_456n],
      [2, null],
      [3, null],
    ],
  );
});

test("a record asleep on the network says so in its own words", async () => {
  const storage = new Memory();
  storage.setItem(STORAGE_KEY, storedText({ ...whole, payments: [], ending: null }));
  readOnlyNetwork(family.publicKey(), () => planOf(shop.publicKey(), 0, 0n), true);
  const practice = new Practice(storage);
  await practice.open();
  assert.equal(practice.state.failure?.reason, "asleep");
  assert.equal(wordsFor(practice.state.failure ?? assert.fail("no failure")).title, "This record is asleep on the network");
  assert.equal(practice.state.who?.family, family.publicKey(), "an asleep record never costs the keys");
});
