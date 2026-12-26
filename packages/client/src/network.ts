import { rpc } from "@stellar/stellar-sdk";
import { sleep, waitForTransaction } from "./send.ts";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const SDF_FRIENDBOT = "https://friendbot.stellar.org/";
const HTTP_TIMEOUT_MS = 30_000;
const FRIENDBOT_RETRY_WAIT_MS = 2_000;

export type Network = {
  server: rpc.Server;
  passphrase: string;
  friendbotUrl: string;
};

/**
 * Connects to the RPC server and refuses to go on unless it reports the
 * Stellar test network passphrase, exactly. Every script calls this before
 * it builds or signs anything.
 */
export async function connectTestnet(url: string = RPC_URL): Promise<Network> {
  const server = new rpc.Server(url, { timeout: HTTP_TIMEOUT_MS });
  const info = await server.getNetwork();
  if (info.passphrase !== TESTNET_PASSPHRASE) {
    throw new Error(
      `The RPC server at ${url} reports the network ${JSON.stringify(info.passphrase)}, ` +
        `not the Stellar test network. Nothing was sent.`,
    );
  }
  return {
    server,
    passphrase: info.passphrase,
    friendbotUrl: info.friendbotUrl || SDF_FRIENDBOT,
  };
}

/**
 * Creates and funds a test account with Friendbot, trying once more after a
 * short wait. Returns the funding transaction hash, or undefined when the
 * account turned out to exist already (a first try that timed out can still
 * have landed, and Friendbot then refuses the second).
 */
export async function fund(net: Network, address: string): Promise<string | undefined> {
  try {
    return await askFriendbot(net, address);
  } catch {
    await sleep(FRIENDBOT_RETRY_WAIT_MS);
    try {
      return await askFriendbot(net, address);
    } catch (error) {
      if (await accountExists(net, address)) return undefined;
      throw new Error(`Friendbot could not fund ${address}: ${errorText(error)}`);
    }
  }
}

export function txLink(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

async function askFriendbot(net: Network, address: string): Promise<string> {
  const url = new URL(net.friendbotUrl);
  url.searchParams.set("addr", address);
  const response = await fetch(url, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`Friendbot answered HTTP ${response.status}`);
  const hash =
    typeof body === "object" && body !== null && "hash" in body && typeof body.hash === "string"
      ? body.hash
      : "";
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Friendbot gave no transaction hash");
  await waitForTransaction(net.server, hash);
  return hash;
}

async function accountExists(net: Network, address: string): Promise<boolean> {
  try {
    await net.server.getAccount(address);
    return true;
  } catch {
    return false;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
