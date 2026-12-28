import { grams4, pricePerOunce } from "../_chain/figures.ts";
import type { PracticeState } from "../_chain/practice.ts";
import type { Stage } from "../_chain/stage.ts";
import { GoldCoin } from "../_site/GoldCoin";
import { accountLink, shortAddress, testDollars } from "./format";

/** True while the shop's bonus can still be earned: reserved, and no month has been missed. */
function bonusWaiting(state: PracticeState, stage: Stage | null): boolean {
  const { plan } = state;
  if (plan === null || !plan.open || plan.bonus <= 0n || stage === null) return false;
  if (stage.kind === "late") return false;
  return !(stage.kind === "over" && plan.paid < plan.terms.months);
}

/** Two cards under the stage: what the plan holds, and the proof of every payment so far. Nothing shows without a plan. */
export function PlanCards({ state, stage }: { state: PracticeState; stage: Stage | null }) {
  const { plan, ending, purses, payments } = state;
  if (plan === null) return null;

  const closed = !plan.open && ending !== null;
  const saved = closed ? ending.grams : plan.grams;
  const bonus = closed ? ending.bonus : plan.bonus;
  const hasBonus = closed ? bonus > 0n : bonusWaiting(state, stage);
  const amount = testDollars(plan.terms.monthlyUsd);

  return (
    <div className="pr-cards">
      <section className="pr-card" aria-labelledby="pr-plan-title">
        <h2 className="pr-card-title" id="pr-plan-title">
          Your plan
        </h2>
        <dl className="pr-rows">
          <div className="pr-row">
            <dt>A month</dt>
            <dd>{amount}</dd>
          </div>
          <div className="pr-row">
            <dt>Length</dt>
            <dd>{`${plan.terms.months} months of ${plan.terms.periodSecs} seconds`}</dd>
          </div>
          <div className="pr-row">
            <dt>Saved</dt>
            <dd>{`${grams4(saved)} grams`}</dd>
          </div>
          <div className="pr-row">
            <dt>{closed ? "Bonus" : "Bonus waiting"}</dt>
            <dd>{hasBonus ? `${grams4(bonus)} grams` : "gone back to the shop"}</dd>
          </div>
          <div className="pr-row">
            <dt>The shop</dt>
            <dd>
              <a href={accountLink(plan.shop)} target="_blank" rel="noopener noreferrer" className="pr-link">
                {shortAddress(plan.shop)}
              </a>
            </dd>
          </div>
          <div className="pr-row">
            <dt>Test dollars left</dt>
            <dd>{purses === null ? "Reading it from the network" : testDollars(purses.familyUsd)}</dd>
          </div>
        </dl>
      </section>

      <section className="pr-card" aria-labelledby="pr-coins-title">
        <h2 className="pr-card-title" id="pr-coins-title">
          Your coins
        </h2>
        {payments.length === 0 ? (
          <p className="pr-card-empty">Every payment shows here with its proof.</p>
        ) : (
          <ul className="pr-coins">
            {payments.map((coin) => (
              <li key={coin.month} className="pr-coin">
                <GoldCoin r={26} big={String(coin.month)} className="pr-coin-picture" />
                <div className="pr-coin-words">
                  <p className="pr-coin-month">{`Month ${coin.month}`}</p>
                  <p>{coin.grams !== null && coin.grams > 0n ? `${grams4(coin.grams)} grams` : "Paid"}</p>
                  {coin.price !== null && <p className="pr-coin-price">{`at ${pricePerOunce(coin.price)}`}</p>}
                </div>
                {coin.link !== null && (
                  <a href={coin.link} target="_blank" rel="noopener noreferrer" className="pr-link">
                    See it<span className="pr-hidden">{` for month ${coin.month}`}</span>
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
