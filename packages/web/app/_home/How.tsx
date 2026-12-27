import { demoShop } from "../_chain/demoShop";
import { PayCard } from "./PayCard";
import { ShopBook } from "./ShopBook";
import { StealCard } from "./StealCard";
import "./how.css";

/** The three working pieces of the product, each talking to the test network while it is touched. */
export function How() {
  return (
    <section id="how" className="section wrap" aria-labelledby="how-title">
      <div className="how-head">
        <h2 id="how-title" className="section-title">
          How a coin is saved
        </h2>
        <p className="section-lead">Three working pieces. Each one talks to the test network while you touch it.</p>
      </div>
      <div className="how-grid">
        <PayCard />
        <StealCard />
        <ShopBook demo={demoShop} />
      </div>
    </section>
  );
}
