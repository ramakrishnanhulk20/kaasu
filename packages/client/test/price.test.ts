/**
 * Reading the live gold price through three servers, copying it to our
 * contract, and the strict reading of our price server's answer. The live
 * servers are faked at the wire, the test network one call at a time, so
 * every disagreement, silence and refusal is exact.
 *
 * Not covered here: the contract's own rules (the acceptance tests), the
 * real live network and our real server (the live scripts), and a server
 * that lies alone about a newer price than the others hold.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { TestContext } from "node:test";
import { Account, Address, Keypair, Networks, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Transaction, rpc } from "@stellar/stellar-sdk";
import type { Contracts } from "../src/kaasu.ts";
import { TESTNET_PASSPHRASE } from "../src/network.ts";
import type { Network } from "../src/network.ts";
import { LIVE_RPC_URLS, askForPrice, copyPrice, parsePrice, priceJson, readLivePrice } from "../src/price.ts";
import type { PriceRecord, PriceStatus } from "../src/price.ts";
import { TxError, toHex } from "../src/send.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const NOW = BigInt(Math.floor(Date.now() / 1_000));
/** The live round just before now, and a price like the one on 28 December 2026. */
const ROUND = NOW - (NOW % 300n);
const PRICE = 361_044_727_886_024_551n;
const HASH = "ab".repeat(32);

/** `count` records, newest first, five minutes apart, the newest at `newest`, each price from `priceAt`. */
function feed(newest: bigint, priceAt: (index: number) => bigint = () => PRICE, count = 20): PriceRecord[] {
  return Array.from({ length: count }, (_, index) => ({ price: priceAt(index), timestamp: newest - 300n * BigInt(index) }));
}

/** `delay` holds back the server's first answer, so the order in which servers answer is fixed. */
type LiveServer = { passphrase?: string; records?: PriceRecord[] | null; decimals?: number; down?: boolean; silent?: boolean; delay?: number };

function scRecord(record: PriceRecord): xdr.ScVal {
  return nativeToScVal(record, { type: { price: ["symbol", "i128"], timestamp: ["symbol", "u64"] } });
}

/** Answers the three live servers by address, as JSON-RPC over the wire. Anything else is refused. */
function liveNetwork(servers: LiveServer[]): { asked: string[] } {
  const asked: string[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const index = LIVE_RPC_URLS.findIndex((known) => url.startsWith(known));
    const server = servers[index];
    if (server === undefined) throw new TypeError(`no fake server at ${url}`);
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: unknown; method: string; params: { transaction: string } };
    asked.push(`${index} ${method}`);
    if (server.down === true) throw new TypeError("fetch failed");
    if (server.silent === true) return new Promise(() => undefined);
    if (server.delay !== undefined && method === "getNetwork") await new Promise((later) => setTimeout(later, server.delay));
    const reply = (result: unknown): Response => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "content-type": "application/json" } });
    if (method === "getNetwork") return reply({ passphrase: server.passphrase ?? Networks.PUBLIC, protocolVersion: 25 });
    const tx = TransactionBuilder.fromXDR(params.transaction, Networks.PUBLIC) as Transaction;
    const op = tx.operations[0];
    assert.ok(op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract");
    const name = String(op.func.invokeContract.functionName);
    const retval =
      name === "decimals"
        ? nativeToScVal(server.decimals ?? 14, { type: "u32" })
        : server.records === null || server.records === undefined
          ? xdr.ScVal.scvVoid()
          : xdr.ScVal.scvVec(server.records.map(scRecord));
    return reply({
      latestLedger: 100,
      minResourceFee: "0",
      transactionData: new SorobanDataBuilder().build().toXDR("base64"),
      results: [{ xdr: retval.toXDR("base64"), auth: [] }],
      events: [],
    });
  };
  return { asked };
}

const contract = (n: number): string => StrKey.encodeContract(new Uint8Array(32).fill(n));
const contracts: Contracts = { plan: contract(1), goldDesk: contract(2), faucet: contract(3), usd: contract(4), gold: contract(5), goldPrice: contract(6) };

type Testnet = { ours: PriceRecord; refuse?: (posted: PriceRecord, state: Testnet) => number | undefined; sent: PriceRecord[] };

/** Our price contract on the test network, answering one call at a time like the server's own client does. */
function testnet(state: Testnet): Network {
  const parsed = (retval: xdr.ScVal): unknown => ({
    _parsed: true,
    id: "1",
    latestLedger: 100,
    events: [],
    minResourceFee: "100",
    transactionData: new SorobanDataBuilder(),
    result: { auth: [], retval },
  });
  const postOf = (tx: Transaction): { name: string; posted: PriceRecord | undefined } => {
    const op = tx.operations[0];
    assert.ok(op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract");
    const call = op.func.invokeContract;
    assert.equal(Address.fromScAddress(call.contractAddress).toString(), contracts.goldPrice);
    const name = String(call.functionName);
    const [price, timestamp] = call.args.map((arg) => scValToNative(arg) as bigint);
    return { name, posted: price === undefined || timestamp === undefined ? undefined : { price, timestamp } };
  };
  const server = {
    getAccount: async (id: string) => new Account(id, "1"),
    simulateTransaction: async (tx: Transaction) => {
      const { name, posted } = postOf(tx);
      if (name === "lastprice") return parsed(scRecord(state.ours));
      assert.equal(name, "post");
      assert.ok(posted !== undefined);
      const refused = state.refuse?.(posted, state);
      if (refused !== undefined) return { _parsed: true, id: "1", latestLedger: 100, events: [], error: `HostError: Error(Contract, #${refused})` };
      return parsed(xdr.ScVal.scvVoid());
    },
    sendTransaction: async (tx: Transaction) => {
      const { posted } = postOf(tx);
      assert.ok(posted !== undefined);
      state.sent.push(posted);
      state.ours = posted;
      return { status: "PENDING", hash: toHex(tx.hash()), latestLedger: 100, latestLedgerCloseTime: "0" };
    },
    getTransaction: async () => ({ status: "SUCCESS", ledger: 101, createdAt: Number(NOW), returnValue: xdr.ScVal.scvVoid() }),
  };
  return { server: server as unknown as rpc.Server, passphrase: TESTNET_PASSPHRASE, friendbotUrl: "" };
}

const fine = (records: PriceRecord[] = feed(ROUND)): LiveServer => ({ records });

test("three servers that agree give the newest price, and a feed of 20 equal prices stands still", async () => {
  liveNetwork([fine(), fine(), fine()]);
  assert.deepEqual(await readLivePrice(), { price: PRICE, timestamp: ROUND, still: true });

  const moving = feed(ROUND, (index) => PRICE + BigInt(index));
  liveNetwork([fine(moving), fine(moving), fine(moving)]);
  assert.deepEqual(await readLivePrice(), { price: PRICE, timestamp: ROUND, still: false });

  const short = feed(ROUND, () => PRICE, 19);
  liveNetwork([fine(short), fine(short), fine(short)]);
  assert.equal((await readLivePrice()).still, false, "19 records say nothing about the last 20");
});

/** The one true history: a different price at every moment, the same on every honest server. */
const honest = (newest: bigint): PriceRecord[] => feed(newest, (index) => PRICE + (ROUND - newest) / 300n + BigInt(index));
/** The honest history with one made-up record on top, stamped a round later. */
const liarOnTop: PriceRecord[] = [{ price: (PRICE * 9n) / 10n, timestamp: ROUND + 300n }, ...honest(ROUND)];

/**
 * Starts a read with the clock stopped, moves it on in steps of `stepMs`,
 * and returns the outcome with the time it took on that clock.
 */
async function timedRead(t: TestContext, stepMs: number): Promise<{ outcome: unknown; ms: number }> {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let outcome: unknown;
  readLivePrice().then((value) => (outcome = value), (error: unknown) => (outcome = error));
  let ms = 0;
  for (let flush = 0; flush < 20; flush += 1) await new Promise((next) => setImmediate(next));
  while (outcome === undefined && ms < 10_000) {
    t.mock.timers.tick(stepMs);
    ms += stepMs;
    for (let flush = 0; flush < 20; flush += 1) await new Promise((next) => setImmediate(next));
  }
  return { outcome, ms };
}

test("two servers with the same newest moment end the wait at once, the third is not waited for", async (t) => {
  liveNetwork([fine(), { silent: true }, fine()]);
  assert.deepEqual(await timedRead(t, 100), { outcome: { price: PRICE, timestamp: ROUND, still: true }, ms: 0 });
});

test("two honest servers a round apart give the older moment they both hold, without waiting", async (t) => {
  liveNetwork([fine(honest(ROUND - 300n)), fine(honest(ROUND)), { silent: true }]);
  assert.deepEqual(await timedRead(t, 100), { outcome: { price: PRICE + 1n, timestamp: ROUND - 300n, still: false }, ms: 0 });
});

test("two answers with no moment in common wait at most 1.5 seconds for the third, then refuse", async (t) => {
  const offset = feed(ROUND - 150n);
  liveNetwork([fine(feed(ROUND)), fine(offset), { silent: true }]);
  const refused = await timedRead(t, 100);
  assert.equal(refused.ms, 1_500);
  assert.match(String(refused.outcome), /no gold price for the same moment/);
  t.mock.timers.reset();
  liveNetwork([fine(feed(ROUND)), fine(offset), { records: feed(ROUND), delay: 1_000 }]);
  assert.deepEqual(await timedRead(t, 100), { outcome: { price: PRICE, timestamp: ROUND, still: true }, ms: 1_000 });
});

test("a server that stamps a newer record than the others is never believed, in any place", async (t) => {
  const places: LiveServer[][] = [
    [{ records: liarOnTop }, { records: honest(ROUND), delay: 10 }, { records: honest(ROUND), delay: 20 }],
    [{ records: honest(ROUND) }, { records: liarOnTop, delay: 10 }, { records: honest(ROUND), delay: 20 }],
    [{ records: honest(ROUND) }, { records: honest(ROUND), delay: 10 }, { records: liarOnTop, delay: 20 }],
  ];
  for (const [place, servers] of places.entries()) {
    liveNetwork(servers);
    const read = await timedRead(t, 10);
    assert.deepEqual(read.outcome, { price: PRICE, timestamp: ROUND, still: false }, `liar in place ${place + 1}`);
    t.mock.timers.reset();
  }
  // The same liar with only one honest server: the moment they share is the honest one.
  liveNetwork([{ records: liarOnTop }, { records: honest(ROUND), delay: 10 }, { down: true }]);
  assert.deepEqual((await timedRead(t, 10)).outcome, { price: PRICE, timestamp: ROUND, still: false });
});

test("a liar whose every price differs makes the read refuse, unless two honest servers answered first", async (t) => {
  const liar = feed(ROUND + 300n, () => (PRICE * 9n) / 10n);
  liveNetwork([{ records: liar }, { records: feed(ROUND), delay: 10 }, { records: feed(ROUND), delay: 20 }]);
  assert.match(String((await timedRead(t, 10)).outcome), /different gold prices/);
  t.mock.timers.reset();
  liveNetwork([{ records: feed(ROUND) }, { records: feed(ROUND), delay: 10 }, { records: liar, delay: 20 }]);
  assert.deepEqual((await timedRead(t, 10)).outcome, { price: PRICE, timestamp: ROUND, still: true });
});

test("a single answer waits at most 3 seconds more for a second, and is then used alone", async (t) => {
  liveNetwork([{ silent: true }, fine(), { silent: true }]);
  assert.deepEqual(await timedRead(t, 100), { outcome: { price: PRICE, timestamp: ROUND, still: true }, ms: 3_000 });
});

test("two servers with different prices for the same moment give nothing", async (t) => {
  liveNetwork([fine(), fine(feed(ROUND, () => PRICE + 1n)), { down: true }]);
  await assert.rejects(readLivePrice(), /different gold prices/);
  // Refused at once, without waiting for a silent third.
  liveNetwork([fine(), fine(feed(ROUND, () => PRICE + 1n)), { silent: true }]);
  const refused = await timedRead(t, 100);
  assert.equal(refused.ms, 0);
  assert.match(String(refused.outcome), /different gold prices/);
  t.mock.timers.reset();
  // Also when the difference is on an older moment than the newest one.
  const older = feed(ROUND - 300n, (index) => (index === 0 ? PRICE + 7n : PRICE));
  liveNetwork([fine(feed(ROUND)), fine(older), { down: true }]);
  await assert.rejects(readLivePrice(), /different gold prices/);
  liveNetwork([fine(feed(ROUND)), fine(feed(ROUND, (index) => (index === 0 ? PRICE + 7n : PRICE))), { down: true }]);
  await assert.rejects(readLivePrice(), /different gold prices/);
});

test("one server down or silent is passed over, and the others are enough", async (t) => {
  liveNetwork([{ down: true }, fine(), fine()]);
  assert.equal((await readLivePrice()).price, PRICE);
  liveNetwork([fine(), { down: true }, { down: true }]);
  assert.equal((await readLivePrice()).price, PRICE);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  liveNetwork([fine(), { silent: true }, fine()]);
  let done: unknown;
  readLivePrice().then((value) => (done = value), (error: unknown) => (done = error));
  for (let step = 0; step < 50 && done === undefined; step += 1) {
    await new Promise((next) => setImmediate(next));
    t.mock.timers.tick(200);
  }
  assert.deepEqual(done, { price: PRICE, timestamp: ROUND, still: true });
});

test("with every server down there is no price", async () => {
  liveNetwork([{ down: true }, { down: true }, { down: true }]);
  await assert.rejects(readLivePrice(), /no live network server gave the gold price/);
});

test("a server on another network is never used, whatever it says", async () => {
  const testnetFeed = feed(ROUND + 300n, () => PRICE * 2n);
  liveNetwork([{ passphrase: TESTNET_PASSPHRASE, records: testnetFeed }, fine(), fine()]);
  assert.deepEqual(await readLivePrice(), { price: PRICE, timestamp: ROUND, still: true });
  liveNetwork([0, 1, 2].map(() => ({ passphrase: TESTNET_PASSPHRASE, records: testnetFeed })));
  await assert.rejects(readLivePrice(), /not a live network server/);
});

test("a feed with a price of zero, another scale or no gold is never used", async () => {
  const zero = feed(ROUND + 300n, (index) => (index === 5 ? 0n : PRICE));
  liveNetwork([fine(zero), fine(), fine()]);
  assert.equal((await readLivePrice()).timestamp, ROUND);
  liveNetwork([fine(zero), { down: true }, { down: true }]);
  await assert.rejects(readLivePrice(), /not above zero/);
  liveNetwork([{ records: feed(ROUND), decimals: 7 }, { records: null }, { down: true }]);
  await assert.rejects(readLivePrice(), /7 decimals.*no gold prices/);
});

test("a live price 240 seconds newer is copied once, signed by the keeper", async () => {
  liveNetwork([fine(), fine(), fine()]);
  const state: Testnet = { ours: { price: PRICE - 5n, timestamp: ROUND - 240n }, sent: [] };
  const status = await copyPrice(testnet(state), contracts, Keypair.random());
  assert.deepEqual(state.sent, [{ price: PRICE, timestamp: ROUND }]);
  assert.equal(status.copied?.length, 64);
  assert.deepEqual({ ...status, copied: null }, { price: PRICE, timestamp: ROUND, still: true, copied: null });
});

test("a live price less than 240 seconds newer is not posted", async () => {
  liveNetwork([fine(), fine(), fine()]);
  const ours = { price: PRICE - 5n, timestamp: ROUND - 239n };
  const state: Testnet = { ours, sent: [] };
  assert.deepEqual(await copyPrice(testnet(state), contracts, Keypair.random()), { ...ours, still: true, copied: null });
  assert.deepEqual(state.sent, []);
});

test("a lost race ends with the price somebody else has just posted", async () => {
  liveNetwork([fine(), fine(), fine()]);
  const rival = (posted: PriceRecord, state: Testnet): number => {
    state.ours = posted;
    return 404;
  };
  const state: Testnet = { ours: { price: PRICE - 5n, timestamp: ROUND - 300n }, refuse: rival, sent: [] };
  assert.deepEqual(await copyPrice(testnet(state), contracts, Keypair.random()), { price: PRICE, timestamp: ROUND, still: true, copied: null });
  assert.deepEqual(state.sent, []);
});

test("a jump the contract refuses leaves a price up to 780 seconds old in use, and an older one is a failure", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Number(NOW) * 1_000 });
  const jump = feed(NOW, () => PRICE * 2n);
  const tooFar = (): number => 405;
  liveNetwork([fine(jump), fine(jump), fine(jump)]);
  const usable = { price: PRICE, timestamp: NOW - 780n };
  assert.deepEqual(await copyPrice(testnet({ ours: usable, refuse: tooFar, sent: [] }), contracts, Keypair.random()), { ...usable, still: true, copied: null });

  liveNetwork([fine(jump), fine(jump), fine(jump)]);
  const stale = { price: PRICE, timestamp: NOW - 781n };
  await assert.rejects(copyPrice(testnet({ ours: stale, refuse: tooFar, sent: [] }), contracts, Keypair.random()), (error: unknown) => error instanceof TxError && error.code === 405);
});

test("a post refused as too soon after another one uses the price that other one posted, however old", async () => {
  liveNetwork([fine(), fine(), fine()]);
  const justPosted = { price: PRICE - 3n, timestamp: NOW - 850n };
  const tooSoon = (_posted: PriceRecord, state: Testnet): number => {
    state.ours = justPosted;
    return 406;
  };
  const state: Testnet = { ours: { price: PRICE - 5n, timestamp: ROUND - 900n }, refuse: tooSoon, sent: [] };
  assert.deepEqual(await copyPrice(testnet(state), contracts, Keypair.random()), { ...justPosted, still: true, copied: null });
  assert.deepEqual(state.sent, []);
});

test("without a live price nothing is posted", async () => {
  liveNetwork([{ down: true }, { down: true }, { down: true }]);
  const state: Testnet = { ours: { price: PRICE, timestamp: ROUND - 900n }, sent: [] };
  await assert.rejects(copyPrice(testnet(state), contracts, Keypair.random()), /no live network server/);
  assert.deepEqual(state.sent, []);
});

const status: PriceStatus = { price: PRICE, timestamp: 1_798_435_200n, still: false, copied: HASH };

test("the server's answer goes out and comes back exactly, and nothing else is read as one", () => {
  const text = priceJson(status);
  assert.equal(text, `{"price":"${PRICE}","timestamp":"1798435200","still":false,"copied":"${HASH}"}`);
  assert.deepEqual(parsePrice(JSON.parse(text)), status);
  assert.deepEqual(parsePrice({ ...JSON.parse(text), copied: null }), { ...status, copied: null });
  const raw = JSON.parse(text) as Record<string, unknown>;
  const bad: unknown[] = [
    null,
    [],
    { ...raw, extra: 1 },
    { ...raw, price: 361 },
    { ...raw, price: "0" },
    { ...raw, price: "-1" },
    { ...raw, price: "0361" },
    { ...raw, price: (1n << 127n).toString() },
    { ...raw, timestamp: (1n << 64n).toString() },
    { ...raw, still: "false" },
    { ...raw, copied: "AB".repeat(32) },
    { ...raw, copied: undefined },
  ];
  for (const [index, value] of bad.entries()) assert.throws(() => parsePrice(value), /price answer/, `case ${index}`);
  assert.throws(() => priceJson({ ...status, price: 0n }), /price answer/);
});

test("asking our server reads a good answer and refuses everything else", async () => {
  const answer = (body: string, status = 200): void => {
    globalThis.fetch = async () => new Response(body, { status, headers: { "content-type": "application/json" } });
  };
  answer(priceJson(status));
  assert.deepEqual(await askForPrice("https://kaasu.example/api/gold-price"), status);
  answer(JSON.stringify({ error: "The live gold price could not be read right now." }), 503);
  await assert.rejects(askForPrice("https://kaasu.example/api/gold-price"), /HTTP 503\): The live gold price could not be read right now\./);
  answer(JSON.stringify({ ...JSON.parse(priceJson(status)), copied: 1 }));
  await assert.rejects(askForPrice("https://kaasu.example/api/gold-price"), /price answer/);
  answer(`{"price":"${"9".repeat(3_000)}"}`);
  await assert.rejects(askForPrice("https://kaasu.example/api/gold-price"), /too long/);
  answer("<html>busy</html>", 502);
  await assert.rejects(askForPrice("https://kaasu.example/api/gold-price"), /not answer in JSON/);
});

test("asking our server never follows a redirect, so a copy without its key cannot be sent back to itself", async () => {
  const { createServer } = await import("node:http");
  let followed = 0;
  const server = createServer((request, response) => {
    if (request.url === "/api/gold-price") {
      response.writeHead(307, { location: "/elsewhere" }).end();
      return;
    }
    followed += 1;
    response.writeHead(200, { "content-type": "application/json" }).end(priceJson(status));
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as { port: number };
  try {
    await assert.rejects(askForPrice(`http://127.0.0.1:${port}/api/gold-price`));
    assert.equal(followed, 0, "the redirect was followed");
  } finally {
    await new Promise((closed) => server.close(closed));
  }
});
