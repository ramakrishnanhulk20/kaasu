/** The network's 7 decimals: this many units make one gram of gold, one test dollar or one lumen. Written here so the figures need no library. */
const UNIT = 10_000_000n;

/** Grams with all 7 decimals, no floating point: 8710840n becomes "0.8710840". */
export function grams7(value: bigint): string {
  return `${value / UNIT}.${(value % UNIT).toString().padStart(7, "0")}`;
}

/** Grams cut to 4 decimals, never rounded up: 8710840n becomes "0.8710". */
export function grams4(value: bigint): string {
  return `${value / UNIT}.${((value % UNIT) / 1000n).toString().padStart(4, "0")}`;
}

/** A gold price with 14 decimals as "$3,570.66", rounded to the cent. */
export function dollars(price: bigint): string {
  const cents = (price + 5n * 10n ** 11n) / 10n ** 12n;
  return `$${(cents / 100n).toLocaleString("en-US")}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** A gold price with 14 decimals as "$3,570.66 an ounce". */
export function pricePerOunce(price: bigint): string {
  return `${dollars(price)} an ounce`;
}

/** An amount of stroops as lumens, exact, with trailing zeros dropped: 100000n becomes "0.01". */
export function lumens(stroops: bigint): string {
  const size = stroops < 0n ? -stroops : stroops;
  const fraction = (size % UNIT).toString().padStart(7, "0").replace(/0+$/, "");
  return `${stroops < 0n ? "-" : ""}${size / UNIT}${fraction === "" ? "" : `.${fraction}`}`;
}
