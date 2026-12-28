import { Address, Contract, Keypair, Operation, SorobanDataBuilder, xdr } from "@stellar/stellar-sdk";
import type { Deployment } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { sendUpkeep } from "../packages/client/src/send.ts";
import { isEntry, runScript } from "./cli.ts";
import { readRecord } from "./record.ts";

/** One day of five-second ledgers. */
const LEDGERS_PER_DAY = 17_280;

/**
 * Lifts the contracts, their code and the gold they hold to the longest life
 * the network allows. Anyone can do it, with nobody's permission, by paying
 * the bill, so the contracts outlive their makers for as long as one person
 * cares. The two token contracts need it most: Stellar's own code lifts them
 * by a week at a time and no more.
 */
export async function keepAlive(net: Network, { contracts, wasm }: Pick<Deployment, "contracts" | "wasm">, payer: Keypair): Promise<boolean> {
  const own = { plan: contracts.plan, goldDesk: contracts.goldDesk, faucet: contracts.faucet, goldPrice: contracts.goldPrice };
  const heldGold = balanceKey(contracts.gold, contracts.plan);
  const keys = [
    ...Object.values({ ...own, usd: contracts.usd, gold: contracts.gold }).map((id) => new Contract(id).getFootprint()),
    heldGold,
    ...Object.values(wasm).map((hash) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: new xdr.Hash(Buffer.from(hash, "hex")) }))),
  ];
  const daysLeft = async (): Promise<number[]> => {
    const { entries, latestLedger } = await net.server.getLedgerEntries(...keys);
    const life = new Map(entries.map(({ key, liveUntilLedgerSeq = 0 }) => [nameOf(key), liveUntilLedgerSeq - latestLedger]));
    // Only the balance may be missing: a plan contract that has never held gold has none yet.
    const asleep = keys.filter((key) => (life.get(nameOf(key)) ?? (nameOf(key) === nameOf(heldGold) ? 0 : -1)) < 0);
    if (asleep.length > 0) throw new Error(`${asleep.length} of ${keys.length} entries are asleep or missing and must be restored first`);
    return [...life.values()].map((ledgers) => Math.floor(ledgers / LEDGERS_PER_DAY));
  };
  const before = await daysLeft();
  const { maxEntryTtl } = await networkLimits(net);
  const sent = await sendUpkeep(net, Operation.extendFootprintTtl({ extendTo: maxEntryTtl - 1 }), new SorobanDataBuilder().setReadOnly(keys), payer);
  const after = await daysLeft();
  console.log(`Kaasu: ${keys.length} contract entries kept alive.`);
  console.log(`  Shortest life before  ${Math.min(...before)} days`);
  console.log(`  Shortest life now     ${Math.min(...after)} days`);
  console.log(`  ${txLink(sent.hash)}`);
  return Math.min(...after) >= Math.min(...before) && Math.min(...after) >= 179;
}

function nameOf(key: xdr.LedgerKey): string {
  return key.toXDR("base64");
}

function balanceKey(token: string, holder: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(token).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(holder).toScVal()]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

async function networkLimits(net: Network): Promise<{ maxEntryTtl: number }> {
  const key = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.configSettingStateArchival }));
  const { entries } = await net.server.getLedgerEntries(key);
  const value = entries[0]?.val;
  if (value?.type !== "configSetting" || value.configSetting.type !== "configSettingStateArchival") throw new Error("the network did not report its storage limits");
  return { maxEntryTtl: value.configSetting.stateArchivalSettings.maxEntryTtl };
}

async function main(): Promise<boolean> {
  const net = await connectTestnet();
  const payer = Keypair.random();
  await fund(net, payer.publicKey());
  return keepAlive(net, readRecord(), payer);
}

if (isEntry(import.meta.url)) await runScript(main);
