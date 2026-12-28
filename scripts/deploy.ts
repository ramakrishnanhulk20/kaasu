import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Address, Asset, Keypair, Operation, StrKey, nativeToScVal } from "@stellar/stellar-sdk";
import type { xdr } from "@stellar/stellar-sdk";
import { GOLD_CODE, PRICE_DECIMALS, USD_CODE, formatAmount, sameAddress } from "../packages/client/src/kaasu.ts";
import type { Deployment } from "../packages/client/src/kaasu.ts";
import { connectTestnet, fund, txLink } from "../packages/client/src/network.ts";
import type { Network } from "../packages/client/src/network.ts";
import { LIVE_ORACLE, readLivePrice } from "../packages/client/src/price.ts";
import { DEPLOY_FEE_CAP_STROOPS, read, send, sendClassic, toHex } from "../packages/client/src/send.ts";
import type { Sent } from "../packages/client/src/send.ts";
import { checkDeployment } from "./check-deployment.ts";
import { isEntry, runScript } from "./cli.ts";
import { keepAlive } from "./keep-alive.ts";
import { ROOT, jsonText, writeRecord } from "./record.ts";

const WASM_DIR = join(ROOT, "packages", "contracts", "target", "wasm32v1-none", "release");
const WASM_FILES = { faucet: "faucet.wasm", goldDesk: "gold_desk.wasm", plan: "plan.wasm", goldPrice: "gold_price.wasm" } as const;
const ENV_LOCAL = join(ROOT, "packages", "web", ".env.local");
const KEEPER_SECRET = "PRICE_KEEPER_SECRET";

type Wasm = { bytes: Uint8Array; hash: Uint8Array; hex: string };

async function deploy(): Promise<boolean> {
  const net = await connectTestnet();
  console.log("a. Network checked: the Stellar test network.");
  const wasm = readWasm();
  for (const [name, file] of Object.entries(WASM_FILES)) {
    console.log(`   ${file.padEnd(16)} sha256 ${wasm[name as keyof typeof WASM_FILES].hex}`);
  }
  // Read before anything is spent: without a live price the price contract cannot be made.
  const live = await readLivePrice();
  const age = Math.floor(Date.now() / 1_000) - Number(live.timestamp);
  console.log(`   Live gold price ${formatAmount(live.price, PRICE_DECIMALS)} dollars per troy ounce, ${age} seconds old, from Reflector ${LIVE_ORACLE} on the live network`);
  const keeper = keeperKey();

  const transactions: Record<string, string> = {};
  const note = (step: string, hash: string | undefined): void => {
    if (hash === undefined) {
      console.log(`   ${step.padEnd(24)} account already existed, no new transaction`);
      return;
    }
    transactions[step] = hash;
    console.log(`   ${step.padEnd(24)} ${txLink(hash)}`);
  };

  console.log("\nb. Three new accounts, made in memory, and the price keeper, all funded by Friendbot");
  const deployer = Keypair.random();
  const usdIssuer = Keypair.random();
  const goldIssuer = Keypair.random();
  console.log(`   deployer       ${deployer.publicKey()}`);
  console.log(`   dollar issuer  ${usdIssuer.publicKey()}`);
  console.log(`   gold issuer    ${goldIssuer.publicKey()}`);
  console.log(`   price keeper   ${keeper.publicKey()}`);
  const funded = await Promise.all([deployer, usdIssuer, goldIssuer, keeper].map((key) => fund(net, key.publicKey())));
  note("fund deployer", funded[0]);
  note("fund dollar issuer", funded[1]);
  note("fund gold issuer", funded[2]);
  note("fund price keeper", funded[3]);

  console.log("\nc. Upload the four contracts");
  const uploads = await Promise.all([
    upload(net, wasm.faucet, deployer).then(async (faucetUpload) => [faucetUpload, await upload(net, wasm.goldPrice, deployer)] as const),
    upload(net, wasm.goldDesk, usdIssuer),
    upload(net, wasm.plan, goldIssuer),
  ]);
  note("upload faucet", uploads[0][0].hash);
  note("upload gold_price", uploads[0][1].hash);
  note("upload gold_desk", uploads[1].hash);
  note("upload plan", uploads[2].hash);

  console.log("\nd. Deploy the two token contracts, and the gold price contract with the live price");
  const usdAsset = new Asset(USD_CODE, usdIssuer.publicKey());
  const goldAsset = new Asset(GOLD_CODE, goldIssuer.publicKey());
  const priceArgs = [addressArg(keeper.publicKey()), nativeToScVal(live.price, { type: "i128" }), nativeToScVal(live.timestamp, { type: "u64" })];
  const [usdSent, goldSent, priceSent] = await Promise.all([
    send(net, Operation.createStellarAssetContract({ asset: usdAsset }), usdIssuer),
    send(net, Operation.createStellarAssetContract({ asset: goldAsset }), goldIssuer),
    send(net, create(deployer, wasm.goldPrice, priceArgs), deployer, { feeCap: DEPLOY_FEE_CAP_STROOPS }),
  ]);
  const usd = createdContract(usdSent, "dollar token", usdAsset.contractId(net.passphrase));
  const gold = createdContract(goldSent, "gold token", goldAsset.contractId(net.passphrase));
  const goldPrice = createdContract(priceSent, "gold price");
  note("deploy dollar token", usdSent.hash);
  note("deploy gold token", goldSent.hash);
  note("deploy gold_price", priceSent.hash);

  console.log("\ne. Deploy the faucet and the gold desk, then the plan");
  const [faucetSent, deskSent] = await Promise.all([
    send(net, create(deployer, wasm.faucet, [addressArg(usd)]), deployer, { feeCap: DEPLOY_FEE_CAP_STROOPS }),
    send(
      net,
      create(goldIssuer, wasm.goldDesk, [addressArg(usd), addressArg(gold), addressArg(goldPrice)]),
      goldIssuer,
      { feeCap: DEPLOY_FEE_CAP_STROOPS },
    ),
  ]);
  const faucet = createdContract(faucetSent, "faucet");
  const desk = createdContract(deskSent, "gold desk");
  note("deploy faucet", faucetSent.hash);
  note("deploy gold_desk", deskSent.hash);
  const planSent = await send(
    net,
    create(deployer, wasm.plan, [addressArg(gold), addressArg(desk)]),
    deployer,
    { feeCap: DEPLOY_FEE_CAP_STROOPS },
  );
  const plan = createdContract(planSent, "plan");
  note("deploy plan", planSent.hash);

  console.log("\nf. Hand the token admins over: dollar to the faucet, gold to the desk");
  const [usdAdminSent, goldAdminSent] = await Promise.all([
    send(net, invoke(usd, "set_admin", [addressArg(faucet)]), usdIssuer),
    send(net, invoke(gold, "set_admin", [addressArg(desk)]), goldIssuer),
  ]);
  note("dollar admin to faucet", usdAdminSent.hash);
  note("gold admin to desk", goldAdminSent.hash);
  const [usdAdmin, goldAdmin] = await Promise.all([read(net, usd, "admin"), read(net, gold, "admin")]);
  requireAdmin("dollar", usdAdmin, faucet);
  requireAdmin("gold", goldAdmin, desk);
  console.log("   Both admins read back from the network and match. Issuers not locked yet.");

  console.log("\ng. Lock both issuers: master key weight 0");
  const [usdLock, goldLock] = await Promise.all([
    sendClassic(net, Operation.setOptions({ masterWeight: 0 }), usdIssuer),
    sendClassic(net, Operation.setOptions({ masterWeight: 0 }), goldIssuer),
  ]);
  note("lock dollar issuer", usdLock.hash);
  note("lock gold issuer", goldLock.hash);

  const record: Deployment = {
    network: "testnet",
    passphrase: net.passphrase,
    ledger: Math.max(usdLock.ledger, goldLock.ledger),
    contracts: { plan, goldDesk: desk, faucet, usd, gold, goldPrice },
    assets: {
      usd: { code: USD_CODE, issuer: usdIssuer.publicKey() },
      gold: { code: GOLD_CODE, issuer: goldIssuer.publicKey() },
    },
    wasm: { plan: wasm.plan.hex, goldDesk: wasm.goldDesk.hex, faucet: wasm.faucet.hex, goldPrice: wasm.goldPrice.hex },
    priceSource: { network: "live", contract: LIVE_ORACLE, keeper: keeper.publicKey() },
    transactions,
  };

  console.log("\nh. Check the deployment against the live network");
  if (!(await checkDeployment(net, record))) {
    console.error("\nThe deployment check FAILED, so deployments/testnet.json was not written. What was deployed:");
    console.error(jsonText(record));
    return false;
  }

  console.log("\ni. Give everything the longest life");
  if (!(await keepAlive(net, record, deployer))) {
    console.error("\nThe contracts are live, but their life was not extended. Run npm run keep-alive.");
    return false;
  }

  console.log("\nj. Write the deployment record");
  const archived = writeRecord(record);
  if (archived !== undefined) console.log(`   earlier record kept at ${relative(ROOT, archived)}`);
  console.log("   deployments/testnet.json written.");
  console.log(`\nDeployed at ledger ${record.ledger}. Nobody holds a key that can create dollars or gold.`);
  console.log("The price keeper's key can post a gold price within bounds, and nothing else.");
  return true;
}

function readWasm(): Record<keyof typeof WASM_FILES, Wasm> {
  const missing = Object.values(WASM_FILES).filter((file) => !existsSync(join(WASM_DIR, file)));
  if (missing.length > 0) {
    throw new Error(
      `Missing contract build: ${missing.join(", ")} in ${relative(ROOT, WASM_DIR)}. ` +
        "Build the contracts first (stellar contract build, in packages/contracts). Nothing was deployed.",
    );
  }
  const load = (file: string): Wasm => {
    const bytes = new Uint8Array(readFileSync(join(WASM_DIR, file)));
    const hash = new Uint8Array(createHash("sha256").update(bytes).digest());
    return { bytes, hash, hex: toHex(hash) };
  };
  return { faucet: load(WASM_FILES.faucet), goldDesk: load(WASM_FILES.goldDesk), plan: load(WASM_FILES.plan), goldPrice: load(WASM_FILES.goldPrice) };
}

/**
 * The one key the price contract takes a price from: PRICE_KEEPER_SECRET from
 * the environment, or a new one appended to packages/web/.env.local, which the
 * web server and the scripts read. The secret is never printed, and a line
 * already in that file is never changed.
 */
function keeperKey(): Keypair {
  const given = process.env[KEEPER_SECRET]?.trim() ?? "";
  if (given !== "") {
    try {
      const keeper = Keypair.fromSecret(given);
      console.log(`   Price keeper key taken from ${KEEPER_SECRET} in the environment.`);
      return keeper;
    } catch {
      throw new Error(`${KEEPER_SECRET} is not a valid Stellar secret key. Nothing was deployed.`);
    }
  }
  const existing = existsSync(ENV_LOCAL) ? readFileSync(ENV_LOCAL, "utf8") : "";
  if (existing.split(/\r?\n/).some((line) => line.trimStart().startsWith(`${KEEPER_SECRET}=`))) {
    throw new Error(
      `packages/web/.env.local already has a ${KEEPER_SECRET} line, but it did not reach this script. ` +
        "Run it as npm run deploy:testnet, which loads that file. Nothing was deployed.",
    );
  }
  const keeper = Keypair.random();
  const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
  appendFileSync(ENV_LOCAL, `${separator}${KEEPER_SECRET}=${keeper.secret()}\n`, { mode: 0o600 });
  console.log(`   A new price keeper key was made and saved as ${KEEPER_SECRET} in ${relative(ROOT, ENV_LOCAL)}.`);
  return keeper;
}

async function upload(net: Network, code: Wasm, source: Keypair): Promise<Sent> {
  const sent = await send(net, Operation.uploadContractWasm({ wasm: code.bytes }), source);
  const returned = sent.value instanceof Uint8Array ? toHex(sent.value) : String(sent.value);
  if (returned !== code.hex) {
    throw new Error(`The network stored code with hash ${returned}, but the local file hashes to ${code.hex}`);
  }
  return sent;
}

function create(deployer: Keypair, code: Wasm, constructorArgs: xdr.ScVal[]): xdr.Operation {
  return Operation.createCustomContract({
    address: Address.fromString(deployer.publicKey()),
    wasmHash: code.hash,
    constructorArgs,
    salt: new Uint8Array(randomBytes(32)),
  });
}

function invoke(contract: string, method: string, args: xdr.ScVal[]): xdr.Operation {
  return Operation.invokeContractFunction({ contract, function: method, args });
}

function addressArg(address: string): xdr.ScVal {
  return Address.fromString(address).toScVal();
}

function createdContract(sent: Sent, what: string, expected?: string): string {
  const found = sent.value;
  if (typeof found !== "string" || !StrKey.isValidContract(found)) {
    throw new Error(`Deploying the ${what} returned ${String(found)}, not a contract address`);
  }
  if (expected !== undefined && !sameAddress(found, expected)) {
    throw new Error(`The ${what} landed at ${found}, but its code and issuer give ${expected}`);
  }
  return found;
}

function requireAdmin(label: string, found: unknown, expected: string): void {
  if (typeof found !== "string" || !sameAddress(found, expected)) {
    throw new Error(
      `The ${label} token admin reads back as ${String(found)}, expected ${expected}. ` +
        "The issuers were NOT locked, so this can be fixed and run again.",
    );
  }
}

if (isEntry(import.meta.url)) await runScript(deploy);
