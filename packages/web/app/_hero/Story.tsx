import { formatAmount } from "@kaasu/client";
import type { ReactNode } from "react";
import { dollars, grams4 } from "../_chain/figures";
import { MONTHS_SHOWN } from "./flow";
import type { Coin, DemoState, Failure } from "./flow";
import type { Phase } from "../_necklace/types";

/** What the main button does when it is pressed. */
export type Press = "act" | "agree" | "retry" | "again";

export type Story = {
  phase: Phase;
  /** Changes when the caption's meaning changes, so the fade runs once per change and not on every tick of a countdown. */
  titleKey: string;
  lineKey: string;
  title: string;
  /** The words that stand in the middle of the necklace instead of the title, one string for each line. Null keeps the title in the caption. */
  big: string[] | null;
  line: ReactNode;
  /** What a screen reader hears: the title, with a countdown's seconds frozen at the first figure. */
  announce: string;
  button: {
    label: string;
    /** Shows the spinner. */
    spinner: boolean;
    /** Ignores presses. The button keeps focus and says aria-disabled. */
    disabled: boolean;
    press: Press;
  };
  /** The large coin is a button only while the story can still take a payment. */
  coinButton: boolean;
};

type Input = {
  state: DemoState;
  /** Seconds to the next month, while the story counts down. */
  seconds: number | null;
  firstSeconds: number | null;
  /** The payment confirmed in the last 2.5 seconds, if any. */
  paid: Coin | null;
};

/** The phase of the necklace for a state. A failure does not change it: the story goes back to the one before. */
export function phaseOf(state: DemoState): Phase {
  const { busy, home, refusal, coins, monthsOver } = state;
  if (home !== null) return "home";
  if (busy?.what === "home") return "leaving";
  if (busy?.what === "shop") return "pulling";
  if (refusal !== null) return "refused";
  if (coins.length >= MONTHS_SHOWN || monthsOver) return "shut";
  return busy === null ? "idle" : "paying";
}

export function tell({ state, seconds, firstSeconds, paid }: Input): Story {
  const phase = phaseOf(state);
  const coinButton = phase === "idle" || phase === "paying";
  const { coins, offer, offerFailed, busy, failure, refusal, home, saved } = state;
  const month = coins.length + 1;

  const make = (
    key: string,
    title: string,
    line: ReactNode,
    label: string,
    options: {
      spinner?: boolean;
      disabled?: boolean;
      press?: Press;
      announce?: string;
      paidLine?: ReactNode;
      big?: string[];
    } = {},
  ): Story => ({
    phase,
    titleKey: key,
    lineKey: options.paidLine === undefined ? key : `${key}:paid`,
    title,
    big: options.big ?? null,
    line: options.paidLine ?? line,
    announce: options.announce ?? title,
    button: {
      label,
      spinner: options.spinner ?? false,
      disabled: options.disabled ?? options.spinner ?? false,
      press: options.press ?? "act",
    },
    coinButton,
  });

  if (failure !== null) return tellFailure(failure, month, make);

  if (home !== null) {
    const line = (
      <>
        {`${grams4(home.family)} grams in your own account, ${home.shop === 0n ? "0" : grams4(home.shop)} in the shop's. Both just read from the network.`}
        {home.link !== null && <> {outside(home.link, "See it arrive")}</>}
      </>
    );
    return make("home", "Your gold is home.", line, "Start again", { press: "again" });
  }

  if (busy?.what === "home") {
    return make("leaving", "Bringing your gold home", "Nobody else has to agree.", "On its way home", { spinner: true });
  }
  if (busy?.what === "shop") {
    const line = `It signed a transfer of all ${grams4(saved)} grams to itself.`;
    return make("pulling", "The shop is pulling.", line, "The shop is trying", {
      spinner: true,
      big: ["The shop", "is pulling."],
    });
  }
  if (refusal !== null) {
    const line = (
      <>
        Stellar turned the shop down. It cannot sign for your plan. {outside(refusal.link, "See the refusal")}
      </>
    );
    return make("refused", "Refused.", line, "Take my gold home", { big: ["Refused."] });
  }

  if (phase === "shut") {
    const line =
      coins.length >= MONTHS_SHOWN
        ? "The owner still has the shop's key, and wants your gold."
        : "The months of this demo ran out. The owner wants your gold.";
    return make("shut", "The shop is shut.", line, "Let the shop try to take it", {
      paidLine: paid === null ? undefined : paidLine(paid),
      big: ["The shop", "is shut."],
    });
  }

  if (busy?.what === "account") {
    return make("account", "Making your test account", "About 15 seconds, the first time only.", "Making your account", {
      spinner: true,
    });
  }
  if (busy?.what === "paying") {
    const title = `Paying month ${busy.month}`;
    return make(`paying-${busy.month}`, title, "The coin turns until the network confirms it.", title, { spinner: true });
  }
  if (busy?.what === "countdown") {
    const left = seconds ?? 1;
    const title = `Month ${busy.month} starts in ${left} ${left === 1 ? "second" : "seconds"}`;
    const first = firstSeconds ?? left;
    return make(`countdown-${busy.month}`, title, "It is paid the moment it starts.", `Month ${busy.month} in ${left} s`, {
      spinner: true,
      announce: `Month ${busy.month} starts in ${first} ${first === 1 ? "second" : "seconds"}`,
    });
  }

  if (offer === null) {
    // The price is the family's only way to check the payment, so the button waits for it.
    return make("price", "Reading the gold price", "The coin is engraved when the price is in.", `Pay month ${month}`, {
      spinner: !offerFailed,
      disabled: true,
    });
  }
  const line = `100 test dollars buys ${grams4(offer.grams)} grams right now. A month lasts 10 seconds here.`;
  return make(`ready-${month}`, `Press the coin to pay month ${month}`, line, `Pay month ${month}`, {
    paidLine: paid === null ? undefined : paidLine(paid),
  });
}

function paidLine(coin: Coin): ReactNode {
  const price = coin.price === null ? "" : ` at ${dollars(coin.price)} an ounce`;
  return (
    <>
      {`Paid. ${grams4(coin.grams)} grams${price}.`}
      {coin.link !== null && <> {outside(coin.link, "See it on the network")}</>}
    </>
  );
}

type Make = (
  key: string,
  title: string,
  line: ReactNode,
  label: string,
  options?: { press?: Press },
) => Story;

function tellFailure(failure: Failure, month: number, make: Make): Story {
  if (failure.fee !== null) {
    const line = `The fee is up to ${formatAmount(failure.fee)} XLM of test money. Nothing was sent.`;
    return make("fail-fee", "The network asks for more than usual", line, "Pay that fee", { press: "agree" });
  }
  if (failure.unclear) {
    const line = (
      <>
        The network has not said if this went through.
        {failure.link !== null && <> {outside(failure.link, "Look it up")}</>}
      </>
    );
    return make("fail-unclear", "Not known yet", line, "Look again", { press: "retry" });
  }
  if (failure.reason === "goldPrice") {
    const line = "Nothing was paid. Your saved gold is not affected.";
    return make("fail-price", "The gold price is not available", line, "Try again", { press: "retry" });
  }
  if (failure.reason === "priceMoved") {
    const line = "Nothing was paid. The coin now shows the new price.";
    return make("fail-moved", "The gold price moved", line, `Pay month ${month}`, { press: "retry" });
  }
  if (failure.reason === "monthsOver") {
    return make("fail-over", "This plan's months are over", "Nothing was paid.", "Start again", { press: "again" });
  }
  const line = (
    <>
      The test network did not answer as expected.
      <details>
        <summary>What it said</summary>
        <p>{failure.message}</p>
      </details>
    </>
  );
  return make("fail-other", "That did not go through", line, "Try again", { press: "retry" });
}

function outside(href: string, text: string): ReactNode {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  );
}
