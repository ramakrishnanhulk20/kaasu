/** The network's 7 decimals, as in figures.ts, written again here so this file needs nothing from the Stellar library. */
const UNIT = 10_000_000n;

/** Whole test dollars read from an amount with 7 decimals: 8500000000n becomes "$850". Cents show only when there are some. */
export function testDollars(value: bigint): string {
  const cents = (value * 100n) / UNIT;
  const whole = (cents / 100n).toLocaleString("en-US");
  const rest = cents % 100n;
  return rest === 0n ? `$${whole}` : `$${whole}.${rest.toString().padStart(2, "0")}`;
}

/** The dollars a month of a plan, as the plain number the choices use: 500000000n becomes 50. */
export function monthlyAmount(monthlyUsd: bigint): number {
  return Number(monthlyUsd / UNIT);
}

/** First four and last four letters of an address. */
export function shortAddress(address: string): string {
  return address.length <= 9 ? address : `${address.slice(0, 4)}\u2026${address.slice(-4)}`;
}

export function accountLink(address: string): string {
  return `https://stellar.expert/explorer/testnet/account/${address}`;
}
