/**
 * How the facts script fills the README's markers from made-up deployment and
 * proof files, which files it refuses, and what the check mode reports.
 *
 * Not covered here: running cargo and the client tests for real, which `npm
 * run facts` does, or whether the explorer links open.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE, txLink } from "../../packages/client/src/network.ts";
import { LIVE_ORACLE } from "../../packages/client/src/price.ts";
import { cargoCounts, fill, findMarkers, lastRun, nodeCounts, readFacts, writeFacts } from "../write-facts.ts";
import type { TestCounts, TestRun } from "../write-facts.ts";

const LEDGER = 500;
const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const hash = (n: number) => n.toString(16).padStart(2, "0").repeat(32);
const counts: TestCounts = {
  contracts: { passed: 188, failed: 0, ignored: 0 },
  client: { passed: 107, failed: 0, skipped: 0, todo: 0, cancelled: 0 },
};
const run: TestRun = { ...counts, at: "28 December 2026, 07:10 UTC" };

const README = [
  "<!-- links -->old<!-- /links -->",
  "| <!-- page: = The front page -->old<!-- /page --> | <!-- page:proof = The proof page -->old<!-- /page --> |",
  "Plan <!-- contract:plan -->old<!-- /contract:plan -->, again <!-- contract:plan -->old<!-- /contract:plan -->.",
  "<!-- tx:payment -->old<!-- /tx:payment --> and <!-- tx:refusal -->old<!-- /tx:refusal -->.",
  "<!-- crowd -->old<!-- /crowd -->, <!-- refusals.count -->old<!-- /refusals.count --> and <!-- refusals.count -->9<!-- /refusals.count -->.",
  "<!-- tests.contracts -->1<!-- /tests.contracts --> and <!-- tests.client -->2<!-- /tests.client -->.",
  "Join <!-- fee.join -->old<!-- /fee.join --> XLM, pay <!-- fee.pay -->old<!-- /fee.pay --> XLM, leave <!-- fee.leave -->old<!-- /fee.leave --> XLM.",
  "<!-- contracts -->",
  "<!-- /contracts -->",
  "<!-- run -->",
  "<!-- /run -->",
  "",
].join("\n");

const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function put(root: string, path: string, value: unknown): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

/** A folder with every file the script reads, each one valid, then changed by `change`. */
function project(change: (files: Record<string, Record<string, unknown>>) => void = () => {}): string {
  const root = mkdtempSync(join(tmpdir(), "write-facts-"));
  roots.push(root);
  const proof = { network: "testnet", deploymentLedger: LEDGER, passed: true };
  const files: Record<string, Record<string, unknown>> = {
    "deployments/testnet.json": {
      network: "testnet",
      passphrase: TESTNET_PASSPHRASE,
      ledger: LEDGER,
      contracts: { plan: contract(1), goldDesk: contract(2), faucet: contract(3), usd: contract(4), gold: contract(5), goldPrice: contract(6) },
      assets: { usd: { code: "TESTUSD", issuer: Keypair.random().publicKey() }, gold: { code: "TESTGOLD", issuer: Keypair.random().publicKey() } },
      wasm: { plan: hash(1), goldDesk: hash(2), faucet: hash(3), goldPrice: hash(4) },
      priceSource: { network: "live", contract: LIVE_ORACLE, keeper: Keypair.random().publicKey() },
      transactions: { "deploy plan": hash(5) },
    },
    "deployments/price-server.json": { url: "" },
    "proof/first-payment.json": {
      ...proof,
      paidAt: "2026-12-28T07:08:51.000Z",
      dollarsPaid: "100",
      gramsCredited: "0.8627397",
      fees: { join: "0.0039152", pay: "0.0016943", leave: "0.0021308" },
      transactions: [{ step: "fund family", hash: hash(7) }, { step: "family pays month 1", hash: hash(8) }],
    },
    "proof/refusals.json": {
      ...proof,
      ranAt: "2026-12-28T07:09:38.267Z",
      results: [
        { attempt: "The shop sends the plan's gold to itself", refused: true, link: txLink(hash(9)) },
        { attempt: "A family pays twice", refused: true, why: "contract error 306" },
      ],
    },
    "proof/crowd.json": { ...proof, ranAt: "2026-12-28T07:09:28.271Z", transactionsWanted: 48, transactionsPassed: 48 },
  };
  change(files);
  for (const [path, value] of Object.entries(files)) put(root, path, value);
  put(root, "packages/contracts/faucet/src/lib.rs", "pub const CLAIM_USD: i128 = 1_000 * 10_000_000;\n");
  put(root, "README.md", README);
  return root;
}

test("every marker is filled from the files, and the markers stay", () => {
  const facts = readFacts(project());
  const { text, changed } = fill(README, facts, run);
  const plan = contract(1);
  assert.match(text, /<!-- links -->\[Docs in the app\]\(packages\/web\/content\/docs\) · \[Proof\]\(proof\) · \[Threat model\]/);
  assert.match(text, /<!-- page: = The front page -->The front page<!-- \/page -->/);
  assert.equal(text.split(`[\`${plan.slice(0, 8)}...\`](https://stellar.expert/explorer/testnet/contract/${plan})`).length, 3);
  assert.ok(text.includes(`<!-- tx:payment -->[100 dollars became 0.8627 grams](${txLink(hash(8))})<!-- /tx:payment -->`));
  assert.ok(text.includes(`[the shop tried to take the plan's gold](${txLink(hash(9))})`));
  assert.match(text, /<!-- crowd -->48 of 48<!-- \/crowd -->, <!-- refusals.count -->2<!-- \/refusals.count --> and <!-- refusals.count -->2</);
  assert.match(text, /<!-- tests.contracts -->188<!-- \/tests.contracts --> and <!-- tests.client -->107</);
  assert.ok(text.includes("Join <!-- fee.join -->0.0039152<!-- /fee.join --> XLM, pay <!-- fee.pay -->0.0016943<!-- /fee.pay --> XLM, leave <!-- fee.leave -->0.0021308<!-- /fee.leave --> XLM."));
  assert.match(text, /\| The faucet \| Gives each new account 1,000 test dollars, once \|/);
  assert.ok(text.includes(`| The test gold | A stand-in for gold, one unit for one gram. Only the gold desk can make more | [\`${contract(5)}\`]`));
  assert.ok(text.includes("### The last run\n\n28 December 2026, 07:10 UTC.\n\n```text\ncargo test in packages/contracts: 188 passed, 0 failed, 0 ignored\n"));
  assert.ok(text.includes("- [`proof/first-payment.json`](proof/first-payment.json): one payment, checked against the live gold price. Passed, 28 December 2026, 07:08 UTC."));
  assert.equal(findMarkers(text).length, findMarkers(README).length);
  assert.ok(changed.includes("page:proof") && changed.includes("run") && changed.includes("contract:plan"));
  assert.deepEqual(fill(text, facts, run), { text, changed: [] });
});

test("a filled url turns the words into links on the live site's origin", () => {
  const facts = readFacts(project((files) => (files["deployments/price-server.json"] = { url: "https://kaasu.example/api/price" })));
  const { text } = fill(README, facts, run);
  assert.match(text, /<!-- links -->\[Live site\]\(https:\/\/kaasu\.example\) · \[Video, 88 seconds\]\(https:\/\/youtu\.be\/x0zjt1PCshs\) · \[Docs\]\(https:\/\/kaasu\.example\/docs\) · \[Proof\]\(https:\/\/kaasu\.example\/proof\) · \[Threat model\]/);
  assert.match(text, /\[The front page\]\(https:\/\/kaasu\.example\/\)/);
  assert.match(text, /\[The proof page\]\(https:\/\/kaasu\.example\/proof\)/);
  assert.throws(() => readFacts(project((files) => (files["deployments/price-server.json"] = { url: "http://kaasu.example" }))), /https/);
});

test("an unknown marker, a missing end, a stray end and one marker inside another each stop it", () => {
  assert.throws(() => findMarkers("<!-- price -->1<!-- /price -->"), /Unknown marker <!-- price -->/);
  assert.throws(() => findMarkers("<!-- crowd -->48 of 48"), /<!-- crowd --> has no end/);
  assert.throws(() => findMarkers("<!-- crowd -->1<!-- /crowd --><!-- /crowd -->"), /has no start/);
  assert.throws(() => findMarkers("<!-- crowd --><!-- tests.client -->1<!-- /tests.client --><!-- /crowd -->"), /stands inside <!-- crowd -->/);
  assert.throws(() => findMarkers("<!-- contract:plan -->x<!-- /contract:gold -->"), /instead of <!-- \/contract:plan -->/);
  assert.throws(() => findMarkers("<!-- crowd -->1<!-- /crowd --> <!-- never closed"), /never closes/);
  assert.throws(() => findMarkers("<!-- page:proof = The [proof] page -->x<!-- /page -->"), /Unknown marker/);
  assert.throws(() => fill("<!-- contract:bank -->x<!-- /contract:bank -->", readFacts(project()), run), /names no contract/);
});

test("fees that the first payment did not record, or that are not amounts, stop it", () => {
  const first = (fees: unknown) => (files: Record<string, Record<string, unknown>>) => (files["proof/first-payment.json"] = { ...files["proof/first-payment.json"], fees });
  assert.throws(() => readFacts(project(first(undefined))), /proof\/first-payment\.json: fees/);
  assert.throws(() => readFacts(project(first({ join: "0.0039152", pay: "0.0016943" }))), /fees\.leave/);
  assert.throws(() => readFacts(project(first({ join: "0.0039152", pay: "about 0.002", leave: "0.0021308" }))), /fees\.pay is not a number/);
});

test("a proof file that did not pass stops it", () => {
  const root = project((files) => (files["proof/crowd.json"] = { ...files["proof/crowd.json"], passed: false }));
  assert.throws(() => readFacts(root), /proof\/crowd\.json did not pass/);
});

test("a proof file from another deployment stops it", () => {
  const root = project((files) => (files["proof/refusals.json"] = { ...files["proof/refusals.json"], deploymentLedger: LEDGER - 1 }));
  assert.throws(() => readFacts(root), /proof\/refusals\.json belongs to the deployment at ledger 499, not the current one at 500/);
});

test("a refusal that went through, or a proof file nobody described, stops it", () => {
  const leaked = project((files) => {
    files["proof/refusals.json"] = { ...files["proof/refusals.json"], results: [{ attempt: "x", refused: false, link: txLink(hash(9)) }] };
  });
  assert.throws(() => readFacts(leaked), /every attempt has to be refused/);
  const extra = project((files) => (files["proof/lottery.json"] = { network: "testnet", deploymentLedger: LEDGER, passed: true }));
  assert.throws(() => readFacts(extra), /proof\/lottery\.json has no description/);
});

test("the check writes nothing, takes the counts from the last run and names what is out of date", async () => {
  const root = project();
  const refuse = async (): Promise<TestCounts> => assert.fail("the check must not run the tests");
  await writeFacts(root, { check: false, tests: async () => counts, now: () => new Date("2026-12-28T07:10:59Z") });
  const written = readFileSync(join(root, "README.md"), "utf8");
  assert.deepEqual(lastRun(written), run);

  const fresh = await writeFacts(root, { check: true, tests: refuse });
  assert.equal(fresh.ok, true);
  assert.match(fresh.report.join("\n"), /taken from the README's last run \(28 December 2026, 07:10 UTC\), not run again/);

  writeFileSync(join(root, "README.md"), written.replace("<!-- crowd -->48 of 48", "<!-- crowd -->47 of 48"));
  const stale = await writeFacts(root, { check: true, tests: refuse });
  assert.equal(stale.ok, false);
  assert.match(stale.report.join("\n"), /Out of date: crowd\./);
  assert.match(readFileSync(join(root, "README.md"), "utf8"), /47 of 48/);
  await assert.rejects(writeFacts(project(), { check: true, tests: refuse }), /no last run/);
});

test("test counts come from the runners' own summaries, and any failure stops it", () => {
  const cargo = [
    "test result: ok. 12 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.20s",
    "test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
    "test result: ok. 30 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 9.10s",
  ].join("\n");
  assert.deepEqual(cargoCounts(cargo, 0), { passed: 42, failed: 0, ignored: 1 });
  assert.throws(() => cargoCounts(`${cargo}\ntest result: FAILED. 3 passed; 1 failed; 0 ignored;`, 101), /cargo test failed: 1 failed/);
  assert.throws(() => cargoCounts("error: could not compile", 101), /cargo test failed/);

  const spec = "ℹ tests 7\nℹ suites 0\nℹ pass 7\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 812.4";
  assert.deepEqual(nodeCounts(spec, 0), { passed: 7, failed: 0, skipped: 0, todo: 0, cancelled: 0 });
  assert.equal(nodeCounts("# Subtest: a\n# tests 5\n# pass 5\n# fail 0\n", 0).passed, 5);
  assert.throws(() => nodeCounts("ℹ tests 7\nℹ pass 6\nℹ fail 1", 1), /test:client failed: 1 failed/);
});
