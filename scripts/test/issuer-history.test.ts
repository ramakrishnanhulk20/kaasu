/**
 * What the deployment check says about the time before an issuer was locked.
 * The network's archive is faked, so each trick is exact.
 *
 * Not covered here: whether the real archive reports every token a contract
 * creates. `npm run collection-day` followed by a look at one of its links
 * shows that it reports the faucet's.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { historyLine } from "../issuer-history.ts";
import type { Operation } from "../issuer-history.ts";

const ISSUER = "GISSUER";
const STRANGER = "GSTRANGER";
const born: Operation = { id: "100", type: "create_account", source_account: "GDEPLOYER", account: ISSUER };
const deployed: Operation = { id: "110", type: "invoke_host_function", source_account: ISSUER, asset_balance_changes: [] };
const locked: Operation = { id: "190", type: "set_options", source_account: ISSUER, master_key_weight: 0 };
const clean = [born, deployed, locked];
const minted = (id: string, issuer = ISSUER): Operation => ({ id, type: "invoke_host_function", source_account: STRANGER, asset_balance_changes: [{ asset_issuer: issuer }] });

/** An archive that holds these operations and hands them out `size` at a time. */
function archive(t: TestContext, operations: Operation[], size = 200): void {
  const all = [...operations].sort((a, b) => Number(a.id) - Number(b.id));
  t.mock.method(globalThis, "fetch", async (address: string) => {
    const { pathname, searchParams } = new URL(address);
    const after = Number(searchParams.get("cursor") ?? 0);
    const mine = pathname.startsWith("/accounts/") ? all.filter((o) => o.source_account === ISSUER || o.account === ISSUER || o.to === ISSUER) : all;
    return Response.json({ _embedded: { records: mine.filter((o) => Number(o.id) > after).slice(0, size) } });
  });
}

test("an issuer that was set up, handed over and locked passes", async (t) => {
  archive(t, [...clean, { id: "120", type: "payment", source_account: STRANGER, to: "GOTHER" }, minted("130", "GANOTHERISSUER")]);
  assert.equal((await historyLine("gold", ISSUER)).ok, true);
});

test("a stranger who sends the issuer a coin changes nothing", async (t) => {
  archive(t, [...clean, { id: "95000", type: "payment", source_account: STRANGER, to: ISSUER }]);
  assert.equal((await historyLine("gold", ISSUER)).ok, true);
});

test("tokens that the contracts create after the lock are not held against the issuer", async (t) => {
  archive(t, [...clean, minted("200")]);
  assert.equal((await historyLine("gold", ISSUER)).ok, true);
});

for (const [what, extra] of [
  ["the issuer paid out tokens itself", { id: "120", type: "payment", source_account: ISSUER, to: STRANGER }],
  ["the issuer created tokens in a call of its own", { ...deployed, id: "120", asset_balance_changes: [{ asset_issuer: ISSUER }] }],
  ["the issuer only signed, inside a stranger's transaction", minted("120")],
] as [string, Operation][]) {
  test(`it fails when ${what}`, async (t) => {
    archive(t, [...clean, extra]);
    assert.equal((await historyLine("gold", ISSUER)).ok, false);
  });
}

const crowd = Array.from({ length: 30 }, (_, i): Operation => ({ id: String(120 + i), type: "payment", source_account: STRANGER, to: "GOTHER" }));

for (const [what, operations] of [
  ["before the lock", [born, deployed, { id: "120", type: "set_options", source_account: ISSUER, signer_key: STRANGER }, locked]],
  ["in the same step as the lock", [born, deployed, { ...locked, signer_key: STRANGER }]],
] as [string, Operation[]][]) {
  test(`it fails when the issuer gave somebody else a key ${what}`, async (t) => {
    archive(t, operations);
    assert.equal((await historyLine("gold", ISSUER)).ok, false);
  });
}

test("a busy network, read over several pages, is no reason to fail", async (t) => {
  archive(t, [...clean, ...crowd], 7);
  assert.equal((await historyLine("gold", ISSUER)).ok, true);
});

test("a creation on a later page is found too", async (t) => {
  archive(t, [...clean, ...crowd, minted("180")], 7);
  assert.equal((await historyLine("gold", ISSUER)).ok, false);
});

test("it fails when the issuer was never locked, or its first days are gone from the archive", async (t) => {
  archive(t, [born, deployed]);
  assert.equal((await historyLine("gold", ISSUER)).ok, false);
  t.mock.restoreAll();
  archive(t, [deployed, locked]);
  assert.equal((await historyLine("gold", ISSUER)).ok, false);
});

test("it fails when the archive does not answer", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  assert.equal((await historyLine("gold", ISSUER)).ok, false);
});
