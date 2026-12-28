import { Keypair } from "@stellar/stellar-sdk";
import { TxError, askForPrice, connectTestnet, copyPrice, priceJson } from "@kaasu/client";
import type { Network, PriceStatus } from "@kaasu/client";
import priceServer from "../../../../../deployments/price-server.json" with { type: "json" };
import { deployment } from "../../_chain/deployment.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Pages opened together share one copy instead of each starting their own. */
const KEPT_MS = 20_000;
/** A failure is kept too, so pages asking again at once do not hammer the public servers. */
const FAILURE_KEPT_MS = 10_000;
const NO_SOURCE = "This copy has no price key and no public price server is set yet.";
const BAD_KEY = "This copy's price key is not a valid Stellar secret key.";
const OWN_KEY_MISSING = "This is the public price server, and its price key is not set.";
const NOT_COPIED = "The live gold price could not be read or copied right now. Try again in a minute.";
const NOT_FORWARDED = "The public price server gave no gold price right now. Try again in a minute.";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
const NO_STORE = { "Cache-Control": "no-store" };

/** Words written here, safe to show anyone: no key, no address, no stack. */
class Plain extends Error {}

let kept: { at: number; status: PriceStatus } | null = null;
let failed: { at: number; error: unknown } | null = null;
let running: Promise<PriceStatus> | null = null;
let connecting: Promise<Network> | null = null;

/**
 * Copies the live gold price to the test network and answers with the price
 * there. With no key in this copy, asks the public price server instead.
 * One copy runs at a time per server. A good answer is kept 20 seconds and a
 * failure 10.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const status = await latest(request.headers.get("host"));
    return new Response(priceJson(status), { status: 200, headers: { ...CORS, ...NO_STORE, "Content-Type": "application/json" } });
  } catch (error) {
    const words = error instanceof Plain ? error.message : secret() === "" ? NOT_FORWARDED : NOT_COPIED;
    const code = error instanceof TxError && error.code !== undefined ? ` (contract error ${error.code})` : "";
    console.error(`gold price: ${words}${code}`);
    return Response.json({ error: words }, { status: 503, headers: { ...CORS, ...NO_STORE } });
  }
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

function latest(host: string | null): Promise<PriceStatus> {
  if (kept !== null && Date.now() - kept.at < KEPT_MS) return Promise.resolve(kept.status);
  if (failed !== null && Date.now() - failed.at < FAILURE_KEPT_MS) return Promise.reject(failed.error);
  running ??= fetchStatus(host)
    .then((status) => {
      kept = { at: Date.now(), status };
      failed = null;
      if (status.copied !== null) console.log(`gold price: copied ${status.price} at ${status.timestamp}, transaction ${status.copied}`);
      return status;
    })
    .catch((error: unknown) => {
      failed = { at: Date.now(), error };
      throw error;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

async function fetchStatus(host: string | null): Promise<PriceStatus> {
  const keeper = keeperKey();
  if (keeper !== null) {
    connecting ??= connectTestnet().catch((error: unknown) => {
      connecting = null;
      throw error;
    });
    return copyPrice(await connecting, deployment.contracts, keeper);
  }
  const url = publicServer();
  if (url === null) throw new Plain(NO_SOURCE);
  // The public server without its key would ask itself, and that request would ask itself again.
  if (new URL(url).host === host) throw new Plain(OWN_KEY_MISSING);
  return askForPrice(url);
}

/** Read by name on every copy and used only to sign. */
function secret(): string {
  return process.env.PRICE_KEEPER_SECRET?.trim() ?? "";
}

function keeperKey(): Keypair | null {
  const text = secret();
  if (text === "") return null;
  try {
    return Keypair.fromSecret(text);
  } catch {
    throw new Plain(BAD_KEY);
  }
}

/** The public price server from deployments/price-server.json: an https address, or none while it is empty. */
function publicServer(): string | null {
  const { url } = priceServer as { url: unknown };
  if (typeof url !== "string" || url === "") return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") throw new Error("not https");
    return parsed.href;
  } catch {
    throw new Plain("The public price server in deployments/price-server.json is not an https address.");
  }
}
