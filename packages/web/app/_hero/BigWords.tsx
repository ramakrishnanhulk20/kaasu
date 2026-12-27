import { Fragment } from "react";
import type { Phase } from "../_necklace/types";

/** The words of the dark half of the story, standing where the large coin was. The page gives it a new key for each phase so its entrance plays again. */
export function BigWords({ phase, lines }: { phase: Phase; lines: string[] }) {
  return (
    <div className="big-words" data-phase={phase}>
      <p className="big-words-text">
        {lines.map((line, index) => (
          <Fragment key={line}>
            {index > 0 && " "}
            <span>{line}</span>
          </Fragment>
        ))}
      </p>
    </div>
  );
}
