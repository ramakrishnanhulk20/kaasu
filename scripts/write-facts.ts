import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UNIT, parseDeployment } from "../packages/client/src/kaasu.ts";
import type { Deployment } from "../packages/client/src/kaasu.ts";
import { txLink } from "../packages/client/src/network.ts";
import { isEntry, runScript } from "./cli.ts";
import { ROOT } from "./record.ts";

/**
 * Fills every marked spot in README.md from the deployment record, the proof
 * files and two real test runs, so no number, address or link there is typed
 * by hand. `--check` writes nothing and reports what is out of date.
 */

const README = "README.md";
const TX_LINK = /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/([0-9a-f]{64})$/;
const HASH = /^[0-9a-f]{64}$/;
const VIDEO = "https://youtu.be/x0zjt1PCshs";
const FIXED = new Set(["links", "crowd", "refusals.count", "tests.contracts", "tests.client", "contracts", "run", "fee.join", "fee.pay", "fee.leave"]);
// Path and words are pasted into a markdown link, so they may hold nothing that could end the link or open a tag.
const PAGE = /^page:((?:[a-z0-9_-]+(?:\/[a-z0-9_-]+)*)?) = ([A-Za-z0-9][A-Za-z0-9 ,.'-]*)$/;
const TEST_MINUTES = 20;
const OUTPUT_CAP = 20_000_000;

/** What each proof file shows. A new proof file stops the script until it has a line here, so the README never leaves one out. */
const PROOF_FILES: Record<string, string> = {
  "first-payment.json": "one payment, checked against the live gold price",
  "crowd.json": "families joining, paying and going home at the same time",
  "refusals.json": "thefts and forbidden actions, each one refused",
  "collection-day.json": "the ways a plan can end at the counter",
  "replay.json": "real collapses played again",
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export type Proof = { file: string; what: string; at: string };

export type Facts = {
  deployment: Deployment;
  /** The live site's origin, or undefined while deployments/price-server.json has no url. */
  origin: string | undefined;
  faucetClaim: string;
  payment: { dollars: string; grams: string; link: string };
  /** What the network charged the first payment's join, pay and leave, in XLM. */
  fees: { join: string; pay: string; leave: string };
  refusals: { count: number; firstLink: string };
  crowd: { passed: number; wanted: number };
  proofs: Proof[];
};

export type CargoCounts = { passed: number; failed: number; ignored: number };
export type NodeCounts = { passed: number; failed: number; skipped: number; todo: number; cancelled: number };
export type TestCounts = { contracts: CargoCounts; client: NodeCounts };
export type TestRun = TestCounts & { at: string };

type Marker = { id: string; from: number; to: number };

/**
 * Every marker in `text`, start to end, in order.
 *
 * @throws on an unknown marker, a marker without its end, an end without its
 * start, one marker inside another, or a comment that never closes.
 */
export function findMarkers(text: string): Marker[] {
  const markers: Marker[] = [];
  let open: { id: string; close: string; from: number } | undefined;
  let comments = 0;
  for (const match of text.matchAll(/<!--([\s\S]*?)-->/g)) {
    comments += 1;
    const inner = (match[1] ?? "").trim();
    if (inner.startsWith("/")) {
      if (!open) throw new Error(`The end marker <!-- ${inner} --> has no start.`);
      if (inner !== open.close) throw new Error(`<!-- ${open.id} --> ends with <!-- ${inner} --> instead of <!-- ${open.close} -->.`);
      markers.push({ id: open.id, from: open.from, to: match.index });
      open = undefined;
      continue;
    }
    if (open) throw new Error(`<!-- ${inner} --> stands inside <!-- ${open.id} -->, which has not ended.`);
    open = { id: inner, close: closeOf(inner), from: match.index + match[0].length };
  }
  if (open) throw new Error(`<!-- ${open.id} --> has no end.`);
  if (text.split("<!--").length - 1 !== comments) throw new Error("A comment opens with <!-- and never closes.");
  return markers;
}

function closeOf(id: string): string {
  if (FIXED.has(id) || /^contract:[A-Za-z]+$/.test(id) || id === "tx:payment" || id === "tx:refusal") return `/${id}`;
  if (PAGE.test(id)) return "/page";
  throw new Error(`Unknown marker <!-- ${id} -->.`);
}

/** The name a marker is reported under: a page by its path, everything else by its id. */
function nameOf(id: string): string {
  const page = PAGE.exec(id);
  return page ? `page:${page[1] ?? ""}` : id;
}

/**
 * Puts the right value between every pair of markers and keeps the markers.
 *
 * @returns the new text and the names of the markers whose value changed.
 */
export function fill(text: string, facts: Facts, run: TestRun): { text: string; changed: string[] } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const changed = new Set<string>();
  let out = "";
  let at = 0;
  for (const marker of findMarkers(text)) {
    const value = valueOf(marker.id, facts, run, eol);
    if (/<!--|-->/.test(value)) throw new Error(`The value for ${nameOf(marker.id)} would hold a marker.`);
    if (text.slice(marker.from, marker.to) !== value) changed.add(nameOf(marker.id));
    out += text.slice(at, marker.from) + value;
    at = marker.to;
  }
  return { text: out + text.slice(at), changed: [...changed] };
}

function valueOf(id: string, facts: Facts, run: TestRun, eol: string): string {
  const site = facts.origin;
  switch (id) {
    case "links":
      return site
        ? `[Live site](${site}) · [Video, 88 seconds](${VIDEO}) · [Docs](${site}/docs) · [Proof](${site}/proof) · [Threat model](docs/security/threat-model.md)`
        : "[Docs in the app](packages/web/content/docs) · [Proof](proof) · [Threat model](docs/security/threat-model.md)";
    case "crowd":
      return `${facts.crowd.passed} of ${facts.crowd.wanted}`;
    case "refusals.count":
      return String(facts.refusals.count);
    case "tests.contracts":
      return String(run.contracts.passed);
    case "tests.client":
      return String(run.client.passed);
    case "fee.join":
      return facts.fees.join;
    case "fee.pay":
      return facts.fees.pay;
    case "fee.leave":
      return facts.fees.leave;
    case "tx:payment":
      return `[${facts.payment.dollars} dollars became ${facts.payment.grams} grams](${facts.payment.link})`;
    case "tx:refusal":
      return `[the shop tried to take the plan's gold](${facts.refusals.firstLink})`;
    case "contracts":
      return block(contractsTable(facts), eol);
    case "run":
      return block(runSection(facts.proofs, run), eol);
  }
  if (id.startsWith("contract:")) {
    const address = contractAddress(facts.deployment, id.slice("contract:".length));
    return `[\`${address.slice(0, 8)}...\`](${contractLink(address)})`;
  }
  const page = PAGE.exec(id);
  if (!page) throw new Error(`Unknown marker <!-- ${id} -->.`);
  const words = page[2] ?? "";
  return site ? `[${words}](${site}/${page[1] ?? ""})` : words;
}

function block(lines: string[], eol: string): string {
  return `${eol}${eol}${lines.join(eol)}${eol}${eol}`;
}

function contractAddress(deployment: Deployment, name: string): string {
  const address = Object.entries(deployment.contracts).find(([key]) => key === name)?.[1];
  if (!address) throw new Error(`<!-- contract:${name} --> names no contract in deployments/testnet.json.`);
  return address;
}

function contractLink(address: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${address}`;
}

function contractsTable(facts: Facts): string[] {
  const rows: [string, string, string][] = [
    ["plan", "The plan", "Holds every family's gold and every shop's bonus pool"],
    ["goldDesk", "The gold desk", "Sells test gold for test dollars at the copied price"],
    ["goldPrice", "The gold price", "Holds a copy of the live gold price"],
    ["faucet", "The faucet", `Gives each new account ${facts.faucetClaim} test dollars, once`],
    ["usd", "The test dollar", "A stand-in for dollars. Only the faucet can make more"],
    ["gold", "The test gold", "A stand-in for gold, one unit for one gram. Only the gold desk can make more"],
  ];
  const missing = Object.keys(facts.deployment.contracts).filter((key) => !rows.some(([name]) => name === key));
  if (missing.length > 0) throw new Error(`The contracts table has no row for ${missing.join(", ")}.`);
  return [
    "| Contract | One job | Address on the test network |",
    "|---|---|---|",
    ...rows.map(([key, title, job]) => {
      const address = contractAddress(facts.deployment, key);
      return `| ${title} | ${job} | [\`${address}\`](${contractLink(address)}) |`;
    }),
  ];
}

function runSection(proofs: Proof[], run: TestRun): string[] {
  return [
    "### The last run",
    "",
    `${run.at}.`,
    "",
    "```text",
    cargoLine(run.contracts),
    nodeLine(run.client),
    "```",
    "",
    ...proofs.map((proof) => `- [\`proof/${proof.file}\`](proof/${proof.file}): ${proof.what}. Passed, ${proof.at}.`),
  ];
}

function cargoLine(counts: CargoCounts): string {
  return `cargo test in packages/contracts: ${counts.passed} passed, ${counts.failed} failed, ${counts.ignored} ignored`;
}

function nodeLine(counts: NodeCounts): string {
  return `npm run test:client: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped, ${counts.todo} todo, ${counts.cancelled} cancelled`;
}

/** A moment as the README writes it, to the minute in UTC. */
export function utc(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())} UTC`;
}

/**
 * The time and test counts of the first last-run block, read back exactly as
 * `runSection` writes them.
 *
 * @throws when there is no last run or it cannot be read.
 */
export function lastRun(text: string): TestRun {
  const marker = findMarkers(text).find((found) => found.id === "run");
  const body = marker ? text.slice(marker.from, marker.to) : "";
  const at = /^(\d{1,2} [A-Z][a-z]+ \d{4}, \d{2}:\d{2} UTC)\.\r?$/m.exec(body)?.[1];
  const cargo = /^cargo test in packages\/contracts: (\d+) passed, (\d+) failed, (\d+) ignored\r?$/m.exec(body);
  const node = /^npm run test:client: (\d+) passed, (\d+) failed, (\d+) skipped, (\d+) todo, (\d+) cancelled\r?$/m.exec(body);
  if (!at || !cargo || !node) throw new Error("README.md has no last run to take the test counts from. Run npm run facts first.");
  const n = (value: string | undefined) => Number(value);
  return {
    at,
    contracts: { passed: n(cargo[1]), failed: n(cargo[2]), ignored: n(cargo[3]) },
    client: { passed: n(node[1]), failed: n(node[2]), skipped: n(node[3]), todo: n(node[4]), cancelled: n(node[5]) },
  };
}

/** Reads and checks every file the README's values come from. Anything missing, unpassed or from another deployment stops it. */
export function readFacts(root: string): Facts {
  const deployment = parseDeployment(readJson(root, "deployments/testnet.json"));
  const proofs = readProofs(root, deployment.ledger);
  const proof = (file: string) => {
    const found = proofs.records.get(file);
    if (!found) throw new Error(`proof/${file} is missing. Run npm run proof.`);
    return found;
  };

  const paid = proof("first-payment.json");
  const payments = list(paid.transactions, "proof/first-payment.json transactions").map((entry) => fields(entry, "a payment step"));
  const pays = payments.filter((step) => typeof step.step === "string" && step.step.startsWith("family pays"));
  if (pays.length !== 1) throw new Error(`proof/first-payment.json should hold one payment step, found ${pays.length}.`);
  const payHash = pays[0]?.hash;
  if (typeof payHash !== "string" || !HASH.test(payHash)) throw new Error("proof/first-payment.json: the payment has no transaction hash.");

  const refused = list(proof("refusals.json").results, "proof/refusals.json results").map((entry) => fields(entry, "a refusal"));
  if (refused.length === 0 || refused.some((entry) => entry.refused !== true)) {
    throw new Error("proof/refusals.json: every attempt has to be refused, and there has to be at least one.");
  }
  const firstLink = refused[0]?.link;
  const firstHash = typeof firstLink === "string" ? TX_LINK.exec(firstLink)?.[1] : undefined;
  if (!firstHash) throw new Error("proof/refusals.json: the first attempt has no explorer link.");

  const charged = fields(paid.fees, "proof/first-payment.json: fees");
  const fees = { join: decimal(charged.join, "fees.join"), pay: decimal(charged.pay, "fees.pay"), leave: decimal(charged.leave, "fees.leave") };

  const crowd = proof("crowd.json");
  return {
    deployment,
    origin: originOf(readJson(root, "deployments/price-server.json")),
    faucetClaim: faucetClaim(root),
    payment: { dollars: decimal(paid.dollarsPaid, "dollarsPaid"), grams: cut(decimal(paid.gramsCredited, "gramsCredited")), link: txLink(payHash) },
    fees,
    refusals: { count: refused.length, firstLink: txLink(firstHash) },
    crowd: { passed: count(crowd.transactionsPassed, "crowd transactionsPassed"), wanted: count(crowd.transactionsWanted, "crowd transactionsWanted") },
    proofs: proofs.lines,
  };
}

function readProofs(root: string, ledger: number): { records: Map<string, Record<string, unknown>>; lines: Proof[] } {
  const folder = join(root, "proof");
  if (!existsSync(folder)) throw new Error("There is no proof folder. Run npm run proof.");
  const records = new Map<string, Record<string, unknown>>();
  const lines: Proof[] = [];
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".json")).sort()) {
    const what = PROOF_FILES[file];
    if (!what) throw new Error(`proof/${file} has no description in scripts/write-facts.ts.`);
    const record = fields(readJson(root, `proof/${file}`), `proof/${file}`);
    if (record.network !== "testnet") throw new Error(`proof/${file} is not from the test network.`);
    if (record.deploymentLedger !== ledger) {
      throw new Error(`proof/${file} belongs to the deployment at ledger ${String(record.deploymentLedger)}, not the current one at ${ledger}. Run it again.`);
    }
    if (record.passed !== true) throw new Error(`proof/${file} did not pass.`);
    const when = record.ranAt ?? record.paidAt;
    if (typeof when !== "string" || Number.isNaN(Date.parse(when)) || new Date(when).toISOString() !== when) {
      throw new Error(`proof/${file} has no time it ran.`);
    }
    records.set(file, record);
    lines.push({ file, what, at: utc(new Date(when)) });
  }
  return { records, lines };
}

function originOf(value: unknown): string | undefined {
  const url = fields(value, "deployments/price-server.json").url;
  if (typeof url !== "string") throw new Error("deployments/price-server.json: url should be text.");
  if (url === "") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("deployments/price-server.json: url is not a web address.");
  }
  if (parsed.protocol !== "https:") throw new Error("deployments/price-server.json: url should start with https.");
  return parsed.origin;
}

/** The faucet's one-time gift in whole test dollars, read from the contract source the way the docs read it. */
function faucetClaim(root: string): string {
  const source = readText(root, "packages/contracts/faucet/src/lib.rs");
  const found = /const CLAIM_USD: [a-z0-9]+ = ([0-9_ *]+);/.exec(source)?.[1];
  if (!found) throw new Error("CLAIM_USD not found in the faucet contract.");
  const units = found.split("*").reduce((product, factor) => product * BigInt(factor.replaceAll("_", "").trim()), 1n);
  if (units % UNIT !== 0n) throw new Error("The faucet's gift is not a whole number of test dollars.");
  return (units / UNIT).toLocaleString("en-US");
}

function decimal(value: unknown, what: string): string {
  if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value)) throw new Error(`proof/first-payment.json: ${what} is not a number.`);
  return value;
}

/** Four decimals, cut rather than rounded, so the README never shows more gold than was credited. */
function cut(value: string): string {
  const [whole, part = ""] = value.split(".");
  return `${whole}.${part.slice(0, 4).padEnd(4, "0")}`;
}

function count(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error(`proof/${what} is not a count.`);
  return value;
}

function fields(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${what} should be a record.`);
  return value as Record<string, unknown>;
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} should be a list.`);
  return value;
}

function readText(root: string, path: string): string {
  const full = join(root, path);
  if (!existsSync(full)) throw new Error(`${path} is missing.`);
  return readFileSync(full, "utf8");
}

function readJson(root: string, path: string): unknown {
  try {
    return JSON.parse(readText(root, path));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${path} is not valid JSON.`);
    throw error;
  }
}

/**
 * The pass counts of every `test result:` line in cargo's output, added up.
 *
 * @throws when cargo failed, a test failed, or nothing was counted.
 */
export function cargoCounts(output: string, code: number | null): CargoCounts {
  const sum: CargoCounts = { passed: 0, failed: 0, ignored: 0 };
  let groups = 0;
  for (const found of output.matchAll(/^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;/gm)) {
    groups += 1;
    sum.passed += Number(found[2]);
    sum.failed += Number(found[3]);
    sum.ignored += Number(found[4]);
  }
  if (code !== 0 || sum.failed > 0 || groups === 0 || sum.passed === 0) {
    throw new Error(`cargo test failed: ${sum.failed} failed, ${sum.passed} passed, exit code ${String(code)}.\n${tail(output)}`);
  }
  return sum;
}

/**
 * The final summary of Node's test runner, in its spec or its TAP shape.
 *
 * @throws when the run failed, a test failed or was cancelled, or there is no summary.
 */
export function nodeCounts(output: string, code: number | null): NodeCounts {
  const last = new Map<string, number>();
  for (const found of output.replace(/\u001b\[[0-9;]*m/g, "").matchAll(/^(?:#|ℹ) (tests|pass|fail|cancelled|skipped|todo) (\d+)\r?$/gm)) {
    last.set(found[1] ?? "", Number(found[2]));
  }
  const get = (key: string) => last.get(key) ?? 0;
  const counts: NodeCounts = { passed: get("pass"), failed: get("fail"), skipped: get("skipped"), todo: get("todo"), cancelled: get("cancelled") };
  if (code !== 0 || !last.has("pass") || !last.has("fail") || counts.failed > 0 || counts.cancelled > 0 || counts.passed === 0) {
    throw new Error(`npm run test:client failed: ${counts.failed} failed, ${counts.passed} passed, exit code ${String(code)}.\n${tail(output)}`);
  }
  return counts;
}

function tail(output: string): string {
  return output.trimEnd().split(/\r?\n/).slice(-25).join("\n");
}

function capture(label: string, command: string, args: string[], cwd: string, shell: boolean): Promise<{ code: number | null; output: string }> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, shell, windowsHide: true });
    let output = "";
    const stop = (reason: string) => {
      child.kill();
      fail(new Error(`${label} ${reason}.`));
    };
    const keep = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > OUTPUT_CAP) stop("printed more than the script will hold");
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => stop(`ran longer than ${TEST_MINUTES} minutes`), TEST_MINUTES * 60_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, output });
    });
  });
}

/** Runs the contract tests and the client tests at the same time. */
export async function runTests(root: string): Promise<TestCounts> {
  // npm is a .cmd file on Windows, which Node starts only through a shell. The command is fixed text.
  const [cargo, client] = await Promise.all([
    capture("cargo test", "cargo", ["test"], join(root, "packages", "contracts"), false),
    capture("npm run test:client", "npm run test:client", [], root, true),
  ]);
  return { contracts: cargoCounts(cargo.output, cargo.code), client: nodeCounts(client.output, client.code) };
}

export type Options = { check: boolean; now?: () => Date; tests?: (root: string) => Promise<TestCounts> };

/**
 * Writes the README's facts, or with `check` only compares them.
 *
 * @returns ok false when `check` finds anything out of date, with the lines to print.
 */
export async function writeFacts(root: string, options: Options): Promise<{ ok: boolean; report: string[] }> {
  const path = join(root, README);
  const text = readText(root, README);
  const facts = readFacts(root);

  if (options.check) {
    const run = lastRun(text);
    const { changed } = fill(text, facts, run);
    const report = [`Test counts taken from the README's last run (${run.at}), not run again.`];
    if (changed.length > 0) return { ok: false, report: [...report, `Out of date: ${changed.join(", ")}. Run npm run facts.`] };
    return { ok: true, report: [...report, "Every fact in README.md is up to date."] };
  }

  const counts = await (options.tests ?? runTests)(root);
  const run: TestRun = { ...counts, at: utc((options.now ?? (() => new Date()))()) };
  const { text: next, changed } = fill(text, facts, run);
  if (next !== text) writeFileSync(path, next);
  return {
    ok: true,
    report: [
      cargoLine(run.contracts),
      nodeLine(run.client),
      changed.length > 0 ? `README.md updated: ${changed.join(", ")}.` : "README.md was already up to date.",
    ],
  };
}

if (isEntry(import.meta.url)) {
  await runScript(async () => {
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== "--check")) throw new Error(`Unknown option ${args.join(" ")}. The only option is --check.`);
    const result = await writeFacts(ROOT, { check: args.includes("--check") });
    for (const line of result.report) console.log(line);
    return result.ok;
  });
}
