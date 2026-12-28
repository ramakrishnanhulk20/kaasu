import { deployment } from "../_chain/deployment";
import { Books } from "./Books";
import "./trust.css";

const PROMISES = [
  { title: "Leave on any day", text: "With every gram you paid for. Nobody has to agree." },
  { title: "One signature is not enough", text: "At the counter the family and the shop both sign, or the gold stays where it is." },
  { title: "If this website is gone", text: "The contract still answers. Anyone can call it with Stellar's own tools." },
  { title: "What it cannot do", text: "Bring back a lost key. And a real gold token may let its issuer take back a balance." },
];

export function Promises() {
  return (
    <section className="section wrap" aria-labelledby="promises-title">
      <div className="trust-panel">
        <div className="trust-top reveal">
          <h2 id="promises-title" className="section-title trust-title">
            <span className="trust-line">No master key.</span>{" "}
            <span className="trust-line trust-gold">Not the shop. Not us.</span>
          </h2>
          <p className="section-lead trust-lead">
            The contracts have no owner and no off switch. Nobody can change the rules, freeze a plan or take saved gold. Our one key
            posts the gold price. It can do nothing else.
          </p>
        </div>

        <Books planContract={deployment.contracts.plan} />

        <ul className="trust-promises reveal">
          {PROMISES.map(({ title, text }) => (
            <li key={title} className="trust-promise">
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
