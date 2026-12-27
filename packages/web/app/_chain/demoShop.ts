import { StrKey } from "@stellar/stellar-sdk";
import record from "../../../../deployments/demo-shop.json" with { type: "json" };
import { deployment } from "./deployment";

export type DemoFamily = { address: string; plan: number; months: number };

export type DemoShop = {
  network: "testnet";
  deploymentLedger: number;
  openedAt: string;
  shop: string;
  /** Gold each new family reserves from the shop's pool, with 7 decimals. */
  bonusGrams: bigint;
  families: DemoFamily[];
};

const TOP_FIELDS = ["network", "deploymentLedger", "openedAt", "shop", "bonusGrams", "families"];
const FAMILY_FIELDS = ["address", "plan", "months"];

/**
 * Checks the demo shop record field by field and returns it typed. Anything
 * missing, extra or malformed is refused, so a damaged file stops the page
 * instead of showing a made-up shop.
 */
export function parseDemoShop(value: unknown): DemoShop {
  const top = struct(value, "demo shop", TOP_FIELDS);
  if (top.network !== "testnet") throw new Error('demo shop.network: expected "testnet"');

  const ledger = top.deploymentLedger;
  if (typeof ledger !== "number" || !Number.isSafeInteger(ledger) || ledger <= 0) {
    throw new Error("demo shop.deploymentLedger: expected a ledger number");
  }
  // A shop opened on other contracts would read as an empty shop here, so it is refused.
  if (ledger !== deployment.ledger) throw new Error("demo shop.deploymentLedger: this shop belongs to other contracts");

  const opened = top.openedAt;
  if (typeof opened !== "string" || !/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(opened) || Number.isNaN(Date.parse(opened))) {
    throw new Error("demo shop.openedAt: expected a date and time as text");
  }

  const bonus = top.bonusGrams;
  if (typeof bonus !== "string" || !/^[0-9]+$/.test(bonus) || BigInt(bonus) <= 0n) {
    throw new Error("demo shop.bonusGrams: expected a whole number above zero, as text");
  }

  const list = top.families;
  if (!Array.isArray(list) || list.length === 0) throw new Error("demo shop.families: expected a list with at least one family");
  const families = list.map((entry, index): DemoFamily => {
    const what = `demo shop.families[${index}]`;
    const fields = struct(entry, what, FAMILY_FIELDS);
    return {
      address: accountOf(fields.address, `${what}.address`),
      plan: countOf(fields.plan, `${what}.plan`),
      months: countOf(fields.months, `${what}.months`),
    };
  });

  return {
    network: "testnet",
    deploymentLedger: ledger,
    openedAt: opened,
    shop: accountOf(top.shop, "demo shop.shop"),
    bonusGrams: BigInt(bonus),
    families,
  };
}

/** The demo shop opened for the home page. */
export const demoShop = parseDemoShop(record);

function struct(value: unknown, what: string, keys: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${what}: expected a record, found ${typeof value}`);
  }
  const found = Object.keys(value).sort().join(", ");
  const wanted = [...keys].sort().join(", ");
  if (found !== wanted) throw new Error(`${what}: expected the fields ${wanted}, found ${found}`);
  return value as Record<string, unknown>;
}

function accountOf(value: unknown, what: string): string {
  if (typeof value !== "string" || !StrKey.isValidEd25519PublicKey(value)) throw new Error(`${what}: expected an account address`);
  return value;
}

function countOf(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error(`${what}: expected a whole number from 1`);
  return value;
}
