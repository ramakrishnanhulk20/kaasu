import file from "../../../../replay/cases.json" with { type: "json" };
import proof from "../../../../proof/replay.json" with { type: "json" };
import { grams4 } from "../_chain/figures";
import { Street } from "./Storefront";
import type { Shop } from "./Storefront";
import "./street.css";

const MONEY: Record<string, (amount: number) => string> = {
  INR: (amount) => `Rs ${amount.toLocaleString("en-US")}`,
  BHD: (amount) => `BD ${amount.toLocaleString("en-US")}`,
  GBP: (amount) => `£${amount.toLocaleString("en-US")}`,
};

/** The grams are a plain number in the proof file. They go through the same cut as every other figure, never rounded up. */
function cutGrams(grams: number): string {
  return `${grams4(BigInt(Math.floor(grams * 1e7)))} g`;
}

/** Joins each case to its replay by id and keeps only what the page shows. A case with no result stops the build. */
function joinShops(): Shop[] {
  return file.cases.map((one) => {
    const result = proof.results.find((found) => found.id === one.id);
    if (result === undefined || result.failed !== null || typeof result.atThePricesOfTheTime?.grams !== "number") {
      throw new Error(`The case ${one.id} has no replay result in proof/replay.json`);
    }
    const money = MONEY[one.exampleSaver.currency];
    const firstLink = one.links[0];
    if (money === undefined) throw new Error(`The case ${one.id} pays in ${one.exampleSaver.currency}, which has no format`);
    if (firstLink === undefined) throw new Error(`The case ${one.id} has no news link`);
    return {
      id: one.id,
      name: one.name,
      place: one.place,
      shut: one.shut,
      whatHappened: one.whatHappened,
      saversGot: one.saversGot,
      caution: one.kaasuDoesNotHelp,
      note: one.note,
      grams: cutGrams(result.atThePricesOfTheTime.grams),
      bought: `${one.exampleSaver.payments} payments of ${money(one.exampleSaver.amount)} would have bought`,
      news: { label: one.id === "farepak-2006" ? "The judge's statement" : "In the news", href: firstLink },
      replay: result.live.home,
      // The replay pays at today's price, so its grams differ from the ones above. The link says its own figure.
      replayed: `Run again at today's price: ${cutGrams(Number(result.live.gramsHome))} home`,
    };
  });
}

/** How much less the gold was worth than the saver paid in, as a whole percent. Worked out from the file. */
function farepakShortfall(): number {
  const result = proof.results.find((found) => found.id === "farepak-2006");
  if (result === undefined) throw new Error("The Farepak replay is missing from proof/replay.json");
  const { paid, worthWhenItShut } = result.atThePricesOfTheTime;
  const percent = Math.round((1 - worthWhenItShut / paid) * 100);
  if (percent < 4 || percent > 6) throw new Error(`The Farepak shortfall is ${percent}%, but the page says about 5%`);
  return percent;
}

function sources(): { gold: string; rates: string } {
  const gold = file.sources.gold.link;
  const rates = file.sources.rates.links[0];
  if (rates === undefined) throw new Error("replay/cases.json names no exchange rate source");
  return { gold, rates };
}

/** Six real shops that shut, each a shutter that lifts to show what happened and what the gold would have done. */
export function Cases() {
  const shops = joinShops();
  const shortfall = farepakShortfall();
  const { gold, rates } = sources();
  return (
    <section id="shut" className="section wrap" aria-labelledby="shut-title">
      <div className="street-head">
        <h2 id="shut-title" className="section-title">
          <span className="street-line">Six real collapses.</span>
          <span className="street-line street-gold">Every gram kept.</span>
        </h2>
        <p className="section-lead">
          A family on an 11-month gold plan would have kept every gram it paid for. In two of them the shop also
          borrowed money from customers, and Kaasu does nothing for that.
        </p>
      </div>
      <Street shops={shops} />
      <p className="street-note">
        The saver in each case is an example: equal payments up to the month the shop shut. No source describes a real
        saver on an 11-month plan. Every gram is about the gold, not its price: in the Farepak case the gold was worth
        about {shortfall}% less than was paid in. Gold prices are{" "}
        <a href={gold} target="_blank" rel="noopener noreferrer">
          World Bank
        </a>{" "}
        monthly averages (an Excel file), exchange rates are the{" "}
        <a href={rates} target="_blank" rel="noopener noreferrer">
          Federal Reserve
        </a>
        's. We ran each case again on the test network, at today's price, and every gram came home.
      </p>
    </section>
  );
}
