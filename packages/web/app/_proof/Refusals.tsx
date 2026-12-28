import Link from "next/link";
import type { CSSProperties } from "react";
import { Seen } from "./Seen";
import { refusals } from "./records";

/** Each slip leans a little, by a fixed amount, so the wall looks pinned up by hand and never changes between visits. */
const TILTS = [0.4, -0.3, 0.6, -0.5, 0.2, -0.6, 0.5, -0.2];

/** Every fourth stamp leans the other way, every third a little less. Where both fall on one slip, the fourth wins. */
function stampTurn(number: number): number {
  if (number % 4 === 0) return 6;
  if (number % 3 === 0) return -5;
  return -9;
}

export function Refusals() {
  const { word, slips } = refusals();
  return (
    <section id="refusals" className="section wrap proof-section" aria-labelledby="refusals-title">
      <h2 id="refusals-title" className="section-title">
        {word} tries. {word} times no.
      </h2>
      <p className="section-lead proof-lead">
        We attacked our own contracts. The first seven are real transactions that the network turned down, each with its link.
        The other eight are stopped one step earlier, before anything is sent, so there is no transaction to show.
      </p>
      <Seen className="proof-wall-box">
        <ul className="proof-wall">
          {slips.map((slip, index) => (
            <li
              key={slip.number}
              className="proof-slip"
              style={{ "--tilt": `${TILTS[index % TILTS.length]}deg` } as CSSProperties}
            >
              <span className="proof-slip-no" aria-hidden="true">
                {slip.number}
              </span>
              <p className="proof-slip-what">{slip.attempt}</p>
              <p className="proof-slip-why">{slip.reason}</p>
              <div className="proof-slip-foot">
                {slip.link === null ? null : (
                  <a
                    className="proof-slip-link"
                    href={slip.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`See the refusal: ${slip.attempt}`}
                  >
                    See the refusal
                  </a>
                )}
                <span
                  className="proof-stamp"
                  style={{ "--turn": `${stampTurn(slip.number)}deg`, "--i": index } as CSSProperties}
                >
                  Refused
                </span>
              </div>
            </li>
          ))}
        </ul>
      </Seen>
      <p className="proof-after">
        <Link href="/#how">Try one yourself on the front page.</Link>
      </p>
    </section>
  );
}
