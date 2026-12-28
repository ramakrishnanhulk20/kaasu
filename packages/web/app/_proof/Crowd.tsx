import type { CSSProperties } from "react";
import { Seen } from "./Seen";
import { crowdFigures, firstPaymentLine } from "./records";

export function Crowd() {
  const { passed, wanted } = crowdFigures();
  const payment = firstPaymentLine();
  return (
    <section id="crowd" className="section wrap proof-section" aria-labelledby="crowd-title">
      <Seen className="proof-crowd" threshold={0.35}>
        <div className="proof-crowd-copy">
          <h2 id="crowd-title" className="proof-crowd-title">
            A crowd at the counter.
          </h2>
          <p className="proof-crowd-figure">
            {passed} of {wanted}
          </p>
          <p className="proof-crowd-unit">transactions went through</p>
          <p className="proof-crowd-text">
            Eight families at two shops joined, paid three months and went home at the same time. No family had to wait for
            another.
          </p>
        </div>
        <ul className="proof-dots" aria-hidden="true">
          {Array.from({ length: wanted }, (_, index) => (
            <li key={index} className="proof-dot" style={{ "--i": index } as CSSProperties} />
          ))}
        </ul>
        <p className="proof-crowd-payment">
          <span>One payment, step by step:</span>{" "}
          <a href={payment.link} target="_blank" rel="noopener noreferrer">
            {payment.sentence}
          </a>
        </p>
      </Seen>
    </section>
  );
}
