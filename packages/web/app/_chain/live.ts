/**
 * The one door to the Stellar library for the home page's browser code. Every
 * other module reaches it through `loadLive()` in connect.ts, so the library
 * (the heaviest script on the page) arrives after the words, not before them.
 */
export { Keypair } from "@stellar/stellar-sdk";
export {
  FeeTooHigh,
  NotKnown,
  TxError,
  UNIT,
  balanceOf,
  claimDollars,
  connectTestnet,
  fund,
  getPlan,
  getShop,
  join,
  leave,
  openGoldLine,
  pay,
  quote,
  sameAddress,
  sleep,
  totals,
  tryToTakeGold,
  txLink,
} from "@kaasu/client";
export { deployment } from "./deployment";
export { freshPrice, freshPriceBeforePaying, quotesFirst } from "./goldPrice";
