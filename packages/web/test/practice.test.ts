/**
 * How the practice engine keeps its one storage entry: a round trip, damaged
 * entries, an entry from other contracts and a storage that throws, and that
 * a failed request for a fresh gold price never stops a step. The
 * network is switched off, so every call that would reach it fails at once.
 * After each case the whole state, every failure message and its plain words
 * are searched for the secret keys.
 *
 * Not covered here: anything that needs the network, such as what the plan
 * contract answers to each action.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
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

test("ten damaged entries are thrown away without a word, and the visitor starts fresh", async () => {
  const other = Keypair.random().secret();
  const damaged = [
    `{"ledger":${deployment.ledger},"family":"${family.secret()}","shop":"${shop.secret()}","plan":1,"pay`,
    text({ extra: true }),
    text({ ending: undefined }),
    text({ family: family.publicKey() }),
    text({ shop: family.secret() }),
    text({ payments: [{ month: 1, grams: 7_123_456, price: null, link: null }] }),
    text({ payments: [{ month: 1, grams: "-7123456", price: null, link: null }] }),
    text({ payments: [{ month: 2, grams: "7123456", price: null, link: null }] }),
    text({ ending: { how: "collected", grams: "1", bonus: "0", link: "https://example.com/tx/1" } }),
    text({ plan: null, shop: other }),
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
