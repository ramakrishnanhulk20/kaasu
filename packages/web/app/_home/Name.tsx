import { Fragment } from "react";
import type { CSSProperties } from "react";
import "./street.css";

/** Braces mark the words that are Tamil. They are split off into spans of their own below. */
const TEXT =
  "Kaasu, {காசு}, is Tamil for a gold coin. A kaasu malai, {காசு மாலை}, is the necklace made of them. Here every month you pay is one coin, and the necklace is yours from the first one.";

const WORDS = spell(TEXT);

function spell(text: string): { word: string; tamil: boolean }[] {
  const out: { word: string; tamil: boolean }[] = [];
  let tamil = false;
  for (const piece of text.split(" ")) {
    let word = piece;
    if (word.startsWith("{")) {
      tamil = true;
      word = word.slice(1);
    }
    const closes = word.includes("}");
    out.push({ word: word.replace("}", ""), tamil });
    if (closes) tamil = false;
  }
  return out;
}

/** Why the product is called Kaasu. The words darken one after another as the block crosses the window. */
export function Name() {
  return (
    <section className="section wrap" aria-labelledby="name-label">
      <div className="name-grid">
        <h2 id="name-label" className="name-label">
          The name
        </h2>
        <p className="name-text">
          {WORDS.map(({ word, tamil }, index) => (
            <Fragment key={index}>
              {index > 0 && " "}
              <span
                className="name-word"
                lang={tamil ? "ta" : undefined}
                data-tamil={tamil ? "true" : undefined}
                style={{ "--i": index, "--last": WORDS.length - 1 } as CSSProperties}
              >
                {word}
              </span>
            </Fragment>
          ))}
        </p>
      </div>
    </section>
  );
}
