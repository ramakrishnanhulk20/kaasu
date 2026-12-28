import { repoJson, repoText } from "./repo";

export type Deployment = {
  passphrase: string;
  ledger: number;
  contracts: Record<string, string>;
  assets: Record<string, { code: string; issuer: string }>;
  wasm: Record<string, string>;
  transactions: Record<string, string>;
};

export const deployment = (): Deployment => repoJson<Deployment>("deployments/testnet.json");

const CONTRACT_FILES = {
  plan: "packages/contracts/plan/src/lib.rs",
  desk: "packages/contracts/gold_desk/src/lib.rs",
  price: "packages/contracts/gold_price/src/lib.rs",
  faucet: "packages/contracts/faucet/src/lib.rs",
} as const;

export type ContractName = keyof typeof CONTRACT_FILES;

export const contractNames = Object.keys(CONTRACT_FILES) as ContractName[];

const source = (contract: ContractName) => repoText(CONTRACT_FILES[contract]);

/** Reads `pub const NAME: type = value;` and evaluates plain products such as `30 * 24 * 60 * 60`. */
export function constant(contract: ContractName, name: string): number {
  const found = new RegExp(`const ${name}: [a-z0-9]+ = ([0-9_ *]+);`).exec(source(contract));
  if (!found?.[1]) throw new Error(`Constant ${name} not found in the ${contract} contract.`);
  return found[1]
    .split("*")
    .map((part) => Number(part.replaceAll("_", "").trim()))
    .reduce((product, factor) => product * factor, 1);
}

export type ErrorEntry = { name: string; code: number; says: string };

/** Every error of a contract with its number and its own one-line description from the source. */
export function errors(contract: ContractName): ErrorEntry[] {
  const block = /pub enum Error \{([\s\S]*?)\n\}/.exec(source(contract));
  if (!block?.[1]) throw new Error(`No error list in the ${contract} contract.`);
  const entries: ErrorEntry[] = [];
  let says: string[] = [];
  for (const line of block[1].split("\n")) {
    const text = line.trim();
    if (text.startsWith("///")) says.push(text.slice(3).trim());
    const entry = /^([A-Za-z]+) = (\d+),$/.exec(text);
    if (entry?.[1] && entry[2]) {
      entries.push({ name: entry[1], code: Number(entry[2]), says: says.join(" ") });
      says = [];
    }
  }
  return entries;
}

export function errorCode(contract: ContractName, name: string): number {
  const found = errors(contract).find((entry) => entry.name === name);
  if (!found) throw new Error(`Error ${name} not found in the ${contract} contract.`);
  return found.code;
}

/** Named figures the pages quote. Each one is computed from a file, never typed. */
export function fact(name: string): string {
  switch (name) {
    case "months.max":
      return String(constant("plan", "MAX_MONTHS"));
    case "month.shortest":
      return `${constant("plan", "MIN_PERIOD_SECS")} seconds`;
    case "month.longest":
      return `${constant("plan", "MAX_PERIOD_SECS") / 86_400} days`;
    case "answer.floor":
      return `${constant("plan", "MIN_ANSWER_SECS")} seconds`;
    case "node.min":
      return repoJson<{ engines: { node: string } }>("package.json").engines.node.replace(">=", "").replace(/\.0$/, "");
    case "priceServer.url": {
      const { url } = repoJson<{ url: string }>("deployments/price-server.json");
      return url === "" ? "not set yet" : url;
    }
    case "keeper.maxAge":
      return `${constant("price", "MAX_PRICE_AGE_SECS") / 60} minutes`;
    case "keeper.minGap":
      return `${constant("price", "MIN_POST_GAP_SECS") / 60} minutes`;
    case "keeper.minStep":
      return `${constant("price", "MIN_STEP_SECS") / 60} minutes`;
    case "keeper.maxJump":
      return `${100 / constant("price", "MAX_JUMP_DIVISOR")} percent`;
    case "keeper.freeJump":
      return `${constant("price", "FREE_JUMP_AFTER_SECS") / 86_400} day`;
    case "price.maxAge":
      return `${constant("desk", "MAX_PRICE_AGE_SECS")} seconds`;
    case "price.maxAgeMinutes":
      return `${constant("desk", "MAX_PRICE_AGE_SECS") / 60} minutes`;
    case "price.decimals":
      return String(constant("desk", "PRICE_DECIMALS"));
    case "faucet.claim":
      return `${(constant("faucet", "CLAIM_USD") / 10_000_000).toLocaleString("en-US")} test dollars`;
    case "tests.contract":
      return String(contractTestCount());
    case "network.passphrase":
      return deployment().passphrase;
    case "asset.usd":
    case "asset.gold": {
      const asset = deployment().assets[name.slice(6)];
      if (!asset) throw new Error(`No asset for fact "${name}".`);
      return asset.code;
    }
    case "network.ledger":
      return String(deployment().ledger);
    default:
      throw new Error(`Unknown fact "${name}". Add it to facts.ts or fix the page.`);
  }
}

/** The count of the last real run, as `npm run facts` wrote it into the README. Counting words in files gave another number than the run. */
function contractTestCount(): number {
  const found = repoText("README.md").match(/<!-- tests\.contracts -->(\d+)<!-- \/tests\.contracts -->/);
  if (!found) throw new Error("README.md has no count of the contract tests. Run npm run facts.");
  return Number(found[1]);
}
