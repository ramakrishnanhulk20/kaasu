import { Asset } from "@stellar/stellar-sdk";
import type { xdr } from "@stellar/stellar-sdk";
import {
  PRICE_DECIMALS,
  deskConfig,
  faucetConfig,
  formatAmount,
  planConfig,
  sameAddress,
} from "../packages/client/src/kaasu.ts";
import type { AssetRecord, Deployment } from "../packages/client/src/kaasu.ts";
import { connectTestnet } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { copiedPrice, priceKeeper, readLiveRecords } from "../packages/client/src/price.ts";
import { read, toHex } from "../packages/client/src/send.ts";
import { isEntry, runScript } from "./cli.ts";
import { historyLine } from "./issuer-history.ts";
import { readRecord } from "./record.ts";

export type Line = { ok: boolean; text: string; detail?: string };

/** 100 XLM in stroops: thousands of posts at about 0.0004 XLM each, so the copy never stops for want of fees. */
const KEEPER_MIN_STROOPS = 1_000_000_000n;

/**
 * Reads the live network and prints one ok or FAIL line per promise the
 * deployment makes: who controls each token, that both issuers are locked
 * for good, that every contract points at the right partners and runs the
 * recorded code, and that the copied gold price has the recorded keeper and
 * the live feed's own figure. Anything that cannot be read counts as a FAIL.
 *
 * @returns true only when every line is ok.
 */
export async function checkDeployment(net: Network, record: Deployment): Promise<boolean> {
  const { contracts, assets, wasm } = record;
  const groups = await Promise.all([
    adminLine(net, "dollar", contracts.usd, contracts.faucet, "faucet").then((line) => [line]),
    adminLine(net, "gold", contracts.gold, contracts.goldDesk, "gold desk").then((line) => [line]),
    issuerLines(net, "dollar", assets.usd.issuer),
    issuerLines(net, "gold", assets.gold.issuer),
    Promise.all([historyLine(net, "dollar", assets.usd, contracts.faucet), historyLine(net, "gold", assets.gold, contracts.goldDesk)]),
    [
      assetAddressLine(net, "dollar", assets.usd, contracts.usd),
      assetAddressLine(net, "gold", assets.gold, contracts.gold),
    ],
    configLines(net, record),
    Promise.all([
      codeLine(net, "plan", contracts.plan, wasm.plan),
      codeLine(net, "gold desk", contracts.goldDesk, wasm.goldDesk),
      codeLine(net, "faucet", contracts.faucet, wasm.faucet),
      codeLine(net, "gold price", contracts.goldPrice, wasm.goldPrice),
    ]),
    priceLines(net, record),
  ]);
  return printLines(groups.flat());
}

export async function adminLine(
  net: Network,
  label: string,
  token: string,
  expected: string,
  expectedName: string,
): Promise<Line> {
  const text = `${label} token admin is the ${expectedName} ${expected}`;
  try {
    const admin = await read(net, token, "admin");
    const ok = typeof admin === "string" && sameAddress(admin, expected);
    return { ok, text, detail: `found ${String(admin)}` };
  } catch (error) {
    return { ok: false, text, detail: errorText(error) };
  }
}

/** The five lines that together mean nobody can sign for this issuer again. */
export async function issuerLines(net: Network, label: string, issuer: string): Promise<Line[]> {
  const who = `${label} issuer ${issuer}`;
  let entry: xdr.AccountEntry;
  try {
    entry = await net.server.getAccountEntry(issuer);
  } catch (error) {
    return [{ ok: false, text: `${who} can be read`, detail: errorText(error) }];
  }
  const master = entry.thresholds.value[0];
  const sponsoring = sponsoredByAccount(entry);
  return [
    { ok: master === 0, text: `${who} has master key weight 0`, detail: `found ${String(master)}` },
    { ok: entry.signers.length === 0, text: `${who} has no other signers`, detail: `found ${entry.signers.length}` },
    {
      ok: entry.numSubEntries === 0,
      text: `${who} has no sub-entries (no trustlines, offers or data)`,
      detail: `found ${entry.numSubEntries}`,
    },
    { ok: sponsoring === 0, text: `${who} sponsors nothing`, detail: `found ${sponsoring}` },
    { ok: entry.flags === 0, text: `${who} has no flags set`, detail: `found flags ${entry.flags}` },
  ];
}

/** The token contract address must be the one the network derives from this code and issuer. */
export function assetAddressLine(net: Network, label: string, asset: AssetRecord, contract: string): Line {
  const text = `${label} token ${contract} is the asset contract of ${asset.code} from its issuer`;
  try {
    const derived = new Asset(asset.code, asset.issuer).contractId(net.passphrase);
    return { ok: sameAddress(derived, contract), text, detail: `derived ${derived}` };
  } catch (error) {
    return { ok: false, text, detail: errorText(error) };
  }
}

export async function configLines(net: Network, record: Deployment): Promise<Line[]> {
  const c = record.contracts;
  const [desk, plan, faucet] = await Promise.all([
    settle(deskConfig(net, c.goldDesk)),
    settle(planConfig(net, c.plan)),
    settle(faucetConfig(net, c.faucet)),
  ]);
  const lines: Line[] = [];
  lines.push(
    ...pointsAt("gold desk config", desk, [
      ["dollar", (v) => v.usd, c.usd],
      ["gold", (v) => v.gold, c.gold],
      ["gold price contract", (v) => v.oracle, c.goldPrice],
    ]),
    ...pointsAt("plan config", plan, [
      ["gold", (v) => v.gold, c.gold],
      ["gold desk", (v) => v.desk, c.goldDesk],
    ]),
    ...pointsAt("faucet config", faucet, [["dollar", (v) => v, c.usd]]),
  );
  return lines;
}

export async function codeLine(net: Network, label: string, contract: string, recorded: string): Promise<Line> {
  const text = `${label} ${contract} runs the recorded code ${recorded}`;
  try {
    const instance = await net.server.getContractInstance(contract);
    const executable = instance.executable;
    if (executable.type !== "contractExecutableWasm") {
      return { ok: false, text, detail: `found executable of type ${executable.type}` };
    }
    const onChain = toHex(executable.wasmHash.value);
    return { ok: onChain === recorded, text, detail: `found ${onChain}` };
  } catch (error) {
    return { ok: false, text, detail: errorText(error) };
  }
}

/**
 * The copied price answers only to the recorded keeper, who has the coins to
 * go on posting, and holds the very figure the live feed published for its
 * time while that time is still among the feed's last 20 records, which reach
 * back about 100 minutes.
 */
export async function priceLines(net: Network, record: Deployment): Promise<Line[]> {
  const { contracts, priceSource } = record;
  const keeperText = `gold price contract takes prices only from the keeper ${priceSource.keeper}`;
  const keeperLine = priceKeeper(net, contracts.goldPrice).then(
    (found): Line => ({ ok: sameAddress(found, priceSource.keeper), text: keeperText, detail: `found ${found}` }),
    (error: unknown): Line => ({ ok: false, text: keeperText, detail: errorText(error) }),
  );
  const coinsText = `price keeper ${priceSource.keeper} holds at least 100 XLM for its fees`;
  const coinsLine = net.server.getAccountEntry(priceSource.keeper).then(
    (entry): Line => {
      const stroops = BigInt(String(entry.balance));
      return { ok: stroops >= KEEPER_MIN_STROOPS, text: coinsText, detail: `found ${formatAmount(stroops)} XLM` };
    },
    (error: unknown): Line => ({ ok: false, text: coinsText, detail: errorText(error) }),
  );
  const figureLine = (async (): Promise<Line> => {
    const base = "copied gold price equals the live feed's own record for its time";
    try {
      const [ours, live] = await Promise.all([copiedPrice(net, contracts), readLiveRecords()]);
      const text = `${base}: ${formatAmount(ours.price, PRICE_DECIMALS)} at ${ours.timestamp}`;
      const same = live.find((entry) => entry.timestamp === ours.timestamp);
      if (same === undefined) {
        const oldest = live.at(-1)?.timestamp ?? 0n;
        if (ours.timestamp < oldest) return { ok: true, text: `${text} is older than the live feed's last 20 records, so it is not compared` };
        return { ok: false, text, detail: "the live feed has no record for that time" };
      }
      return { ok: same.price === ours.price, text, detail: `live feed says ${formatAmount(same.price, PRICE_DECIMALS)}` };
    } catch (error) {
      return { ok: false, text: base, detail: errorText(error) };
    }
  })();
  return Promise.all([keeperLine, coinsLine, figureLine]);
}

/** Prints each line and returns true only when every one is ok. */
export function printLines(lines: Line[]): boolean {
  for (const line of lines) {
    console.log(line.ok ? `  ok    ${line.text}` : `  FAIL  ${line.text}${line.detail ? `: ${line.detail}` : ""}`);
  }
  return lines.length > 0 && lines.every((line) => line.ok);
}

type Settled<T> = { value: T } | { error: string };

async function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  try {
    return { value: await promise };
  } catch (error) {
    return { error: errorText(error) };
  }
}

function pointsAt<T>(
  what: string,
  config: Settled<T>,
  expectations: [name: string, pick: (value: T) => string, expected: string][],
): Line[] {
  return expectations.map(([name, pick, expected]) => {
    const text = `${what} points at the ${name} ${expected}`;
    if ("error" in config) return { ok: false, text, detail: config.error };
    const found = pick(config.value);
    return { ok: sameAddress(found, expected), text, detail: `found ${found}` };
  });
}

function sponsoredByAccount(entry: xdr.AccountEntry): number {
  if (entry.ext.type !== "v1") return 0;
  const inner = entry.ext.v1.ext;
  return inner.type === "v2" ? inner.v2.numSponsoring : 0;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<boolean> {
  const net = await connectTestnet();
  const record = readRecord();
  console.log(`Checking the deployment recorded at ledger ${record.ledger} against the live test network.\n`);
  const passed = await checkDeployment(net, record);
  console.log(passed ? "\nEvery check passed." : "\nAt least one check FAILED.");
  return passed;
}

if (isEntry(import.meta.url)) await runScript(main);
