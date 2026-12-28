import { lumens } from "./figures.ts";
import type { Action, Failure } from "./practice.ts";

export type Words = { title: string; line: string; button: string };

const TRY = "Try again";
const BACK = "Back";
const SEE = "See my gold";
const GOLD_PRICE: Words = {
  title: "The gold price is not available",
  line: "Nothing was paid. Your saved gold is not affected. Try again in a few minutes.",
  button: TRY,
};
const ASLEEP: Words = {
  title: "This record is asleep on the network",
  line: "Nothing is lost. It has to be woken first. Try again in a minute.",
  button: TRY,
};
/** Sentences that speak of money moving or staying. */
const MONEY = /money|paid|nothing was sent|dollars stayed/i;
const PRICE_MOVED: Words = {
  title: "The gold price moved",
  line: "Nothing was paid. Today's price gives less gold than you were shown. Look at the new weight and pay again.",
  button: "See the new weight",
};

const PLAN: Record<number, Words> = {
  301: { title: "No necklace found", line: "There is no plan for this account, so no money moved. Start a new practice necklace.", button: "Start again" },
  302: { title: "This necklace is closed", line: "Its gold has already gone out. Nothing more can be paid in or taken out.", button: SEE },
  303: { title: "The family and the shop are the same", line: "No plan was opened and no money moved. A shop cannot save with itself.", button: "Start again" },
  304: { title: "That plan is not on offer", line: "No plan was opened and no money moved. Pick one of the amounts and lengths shown.", button: "Choose again" },
  305: { title: "The shop's bonus gold is short", line: "No plan was opened and no money moved. The shop has to set more gold aside for bonuses first.", button: TRY },
  306: { title: "This month has not started yet", line: "Nothing was paid. Pay once the month opens.", button: BACK },
  307: { title: "This plan's months are over", line: "Nothing was paid. Your saved gold is safe: collect it at the shop or take it home.", button: SEE },
  308: { title: "Every month is paid", line: "Nothing was paid twice. Your gold waits for collection day.", button: SEE },
  309: { title: "The gold did not arrive as promised", line: "The whole payment was undone and your dollars stayed with you. Try again.", button: TRY },
  310: PRICE_MOVED,
  311: { title: "That amount is not above zero", line: "No money moved. Enter an amount above zero.", button: BACK },
  312: { title: "The plan's figures do not add up", line: "This step was stopped and no money moved. Your saved gold stays where it is. Please tell us.", button: TRY },
  313: { title: "The weights do not match", line: "Nothing was handed over. The weight signed is not what the plan holds now. Read the plan again and sign the new weight.", button: TRY },
  314: { title: "There is no gold to hand over", line: "No money moved. Pay at least one month first.", button: BACK },
  315: { title: "Not every month is paid", line: "No money moved. Knocking is for a plan with every month paid on time.", button: BACK },
  316: { title: "There is no bonus on this plan", line: "No money moved. The bonus is back with the shop, so there is nothing to knock for or take back.", button: BACK },
  317: { title: "You already knocked", line: "No money moved. The shop has until its answer time to come to the counter.", button: "Wait for the shop" },
  318: { title: "Nobody has knocked", line: "No money moved. The family knocks first.", button: BACK },
  319: { title: "The family is waiting at the counter", line: "The bonus stays with the plan while a knock is open. Answer the family first.", button: BACK },
  320: { title: "Too early for this", line: "No money moved. Try again a little later.", button: BACK },
  321: { title: "Too late for this", line: "No money moved. The time for this step is over.", button: BACK },
  322: { title: "That month is already paid", line: "Nothing was paid twice. The next payment is for the next month.", button: SEE },
  323: { title: "More gold than one account can hold", line: "Nothing was paid. Take the gold saved so far home, or to the shop.", button: SEE },
};

/** The same codes say something else depending on who pressed what. */
const PLAN_BY_ACTION: Partial<Record<Action, Record<number, Words>>> = {
  knock: {
    320: { title: "Collection day has not come", line: "No money moved. Knock once the last month is over.", button: BACK },
    321: { title: "Collection time is over", line: "No money moved. You can still collect at the counter with the shop, or take your gold home.", button: SEE },
  },
  answer: {
    321: { title: "Too late to answer", line: "The family's knock went unanswered. Their gold and the bonus can now go home with them.", button: SEE },
  },
  claimMissed: {
    320: { title: "The shop still has time to answer", line: "No money moved. If the shop stays away, claim when its time is up.", button: BACK },
  },
  releaseBonus: {
    320: { title: "Too early to take the bonus back", line: "The bonus stays with the plan for now. Try again once the family's time to collect is over.", button: BACK },
  },
};

const DESK: Record<number, Words> = {
  101: { title: "That amount cannot be bought", line: "Nothing was paid. Pick an amount above zero.", button: BACK },
  102: GOLD_PRICE,
  103: GOLD_PRICE,
  104: GOLD_PRICE,
  105: GOLD_PRICE,
  106: { ...GOLD_PRICE, title: "The gold price is out of date" },
  107: { title: "That amount is too large", line: "Nothing was paid. Pick a smaller amount.", button: BACK },
  108: { title: "That buys no gold at all", line: "Nothing was paid. The amount is too small for even the smallest weight.", button: BACK },
  109: PRICE_MOVED,
};

const FAUCET: Record<number, Words> = {
  201: { title: "Test dollars already given", line: "This account has had its 1,000 test dollars. No money moved. Carry on with what it holds.", button: "Carry on" },
};

/** Stellar's own token record, which holds the test dollars and the test gold. */
const TOKEN: Record<number, Words> = {
  4: { title: "This account may not move that", line: "No money moved. Only the owner of the gold or dollars can send them.", button: BACK },
  5: { title: "A signature was missing", line: "No money moved. Try again.", button: TRY },
  6: { title: "That account does not exist yet", line: "No money moved. Wait a few seconds for the test account to be made, then try again.", button: TRY },
  7: { title: "This account cannot hold that", line: "No money moved. Use an ordinary account.", button: BACK },
  8: { title: "An amount below zero", line: "No money moved. Enter an amount above zero.", button: BACK },
  9: { title: "No permission for that amount", line: "No money moved. Try again.", button: TRY },
  10: { title: "Not enough money in the account", line: "Nothing was paid. The account holds fewer test dollars or less gold than this needs.", button: SEE },
  11: { title: "This account's money is frozen", line: "No money moved. Nothing can be paid from it.", button: BACK },
  12: { title: "That figure is too large", line: "No money moved. Pick a smaller amount.", button: BACK },
  13: { title: "This account cannot hold that yet", line: "No money moved. It has to be set up to hold gold or test dollars first. Try again.", button: TRY },
  14: { title: "The account needs more test coins", line: "No money moved. Stellar keeps a small deposit on every account and this one is short.", button: BACK },
  15: { title: "This account holds too many kinds of things", line: "No money moved. Use a fresh practice account.", button: "Start again" },
};

/**
 * Plain words for a failure: what happened to the money and what to do next.
 * Every contract error a screen can meet has words, a code with none of its
 * own gets the words of its range, and anything else the general case. A
 * start that failed says only that no plan was opened: by its later steps the
 * test dollars and the pool gold have moved.
 */
export function wordsFor(failure: Failure): Words {
  const words = plainWords(failure);
  return failure.action === "start" && !failure.unclear ? afterStart(words) : words;
}

function afterStart(words: Words): Words {
  const rest = words.line.split(/(?<=\.) /).filter((sentence) => !MONEY.test(sentence) && !sentence.startsWith("No plan was opened"));
  return { ...words, line: ["No plan was opened.", ...rest].join(" ") };
}

function plainWords(failure: Failure): Words {
  if (failure.fee !== null) {
    return {
      title: "The network asks for more than usual",
      line: `The fee is up to ${lumens(failure.fee)} XLM of test money. Nothing was sent.`,
      button: "Pay that fee",
    };
  }
  if (failure.feeTooHigh) {
    return {
      title: "The network asks for more than usual",
      line:
        failure.action === "start"
          ? "The fee for this step is above what it may pay, so it was not sent. Try again in a minute."
          : "The fee is above what this step may pay, so nothing was sent and no money moved. Try again in a minute.",
      button: TRY,
    };
  }
  if (failure.unclear) {
    return {
      title: "Not known yet",
      line: "The network has not said if this went through. Looking again checks first, so nothing is paid twice.",
      button: "Look again",
    };
  }
  if (failure.reason === "asleep") return ASLEEP;
  const code = failure.code;
  if (code !== undefined) {
    const known = (failure.action === null ? undefined : PLAN_BY_ACTION[failure.action]?.[code]) ?? PLAN[code] ?? DESK[code] ?? FAUCET[code] ?? TOKEN[code];
    if (known !== undefined) return known;
    if (code >= 301 && code <= 399) return { title: "The plan turned this down", line: "No money moved. Read the plan again and try once more.", button: TRY };
    if (code >= 101 && code <= 199) return { title: "The gold seller turned this down", line: "Nothing was paid. Try again in a few minutes.", button: TRY };
    if (code >= 201 && code <= 299) return { title: "The test dollars could not be given", line: "No money moved. Try again.", button: TRY };
    if (code >= 1 && code <= 15) return { title: "The gold or dollars could not move", line: "No money moved. Try again.", button: TRY };
  }
  if (failure.action === null) {
    return { title: "The network did not answer", line: "Your gold has not moved. The figures on screen may be out of date. Try again.", button: TRY };
  }
  return { title: "That did not go through", line: "The test network turned this down, so no money moved. Try again.", button: TRY };
}
