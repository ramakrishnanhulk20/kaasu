import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { PRICE_DECIMALS, formatAmount } from "../packages/client/src/kaasu.ts";
import type { Deployment } from "../packages/client/src/kaasu.ts";
import type { Network } from "../packages/client/src/network.ts";
import { txLink } from "../packages/client/src/network.ts";
import { askForPrice, copyPrice } from "../packages/client/src/price.ts";
import type { PriceStatus } from "../packages/client/src/price.ts";
import { errorMessage } from "./cli.ts";
import { ROOT } from "./record.ts";

/** The desk takes a price up to 15 minutes old, so a run copies again every eight. */
const AGAIN_AFTER_MS = 8 * 60_000;
/** Set by proof.ts for the scripts it starts, so five scripts at once do not copy five times. */
export const FRESH_AT_ENV = "KAASU_PRICE_FRESH_AT";
const PRICE_SERVER_PATH = join(ROOT, "deployments", "price-server.json");

let freshAt = inheritedTime();
let running: Promise<void> | null = null;
let again: ReturnType<typeof setInterval> | null = null;

/**
 * Makes sure the test network holds a gold price fresh enough to pay with:
 * now, and again every eight minutes for as long as the script runs. With
 * PRICE_KEEPER_SECRET in the environment it copies the live price itself,
 * otherwise it asks the public price server.
 *
 * @throws with plain words when neither is set or no price could be had.
 */
export async function freshPrice(net: Network, record: Deployment): Promise<void> {
  again ??= setInterval(() => {
    refresh(net, record).catch((error: unknown) => console.log(`Gold price not copied again: ${errorMessage(error)}`));
  }, AGAIN_AFTER_MS).unref();
  await refresh(net, record);
}

function refresh(net: Network, record: Deployment): Promise<void> {
  if (Date.now() - freshAt < AGAIN_AFTER_MS - 1_000) return Promise.resolve();
  running ??= copyOrAsk(net, record)
    .then((status) => {
      freshAt = Date.now();
      console.log(priceLine(status));
    })
    .finally(() => {
      running = null;
    });
  return running;
}

async function copyOrAsk(net: Network, record: Deployment): Promise<PriceStatus> {
  const secret = process.env.PRICE_KEEPER_SECRET?.trim() ?? "";
  if (secret !== "") {
    let keeper: Keypair;
    try {
      keeper = Keypair.fromSecret(secret);
    } catch {
      throw new Error("PRICE_KEEPER_SECRET is not a valid Stellar secret key. Nothing was sent.");
    }
    if (keeper.publicKey() !== record.priceSource.keeper) {
      throw new Error("PRICE_KEEPER_SECRET is not the key of the price keeper in deployments/testnet.json. Nothing was sent.");
    }
    return copyPrice(net, record.contracts, keeper);
  }
  const url = publicServer();
  if (url === null) {
    throw new Error(
      "This copy has no price key (PRICE_KEEPER_SECRET in packages/web/.env.local) and no public price server " +
        "(deployments/price-server.json), so it cannot bring the test network a fresh gold price. Nothing was sent.",
    );
  }
  return askForPrice(url);
}

function priceLine(status: PriceStatus): string {
  const at = new Date(Number(status.timestamp) * 1_000).toISOString().slice(11, 19);
  const how = status.copied === null ? "already on the test network" : `copied now, ${txLink(status.copied)}`;
  const still = status.still ? " The gold market is closed: the live price stands still." : "";
  return `Gold price ${formatAmount(status.price, PRICE_DECIMALS)} dollars per troy ounce from ${at} UTC, ${how}.${still}`;
}

function publicServer(): string | null {
  if (!existsSync(PRICE_SERVER_PATH)) return null;
  const value: unknown = JSON.parse(readFileSync(PRICE_SERVER_PATH, "utf8"));
  const url = typeof value === "object" && value !== null && "url" in value ? value.url : undefined;
  if (url === "" || url === undefined) return null;
  if (typeof url !== "string" || !url.startsWith("https://")) throw new Error("deployments/price-server.json: url must be empty or an https address");
  return url;
}

function inheritedTime(): number {
  const value = Number(process.env[FRESH_AT_ENV]);
  return Number.isSafeInteger(value) && value > 0 && value <= Date.now() ? value : 0;
}
