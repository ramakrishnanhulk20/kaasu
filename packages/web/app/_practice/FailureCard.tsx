"use client";

import { wordsFor } from "../_chain/words.ts";
import { usePractice } from "./PracticeProvider";
import { askForNewReading } from "./reread";
import "./practice.css";

/** The one word of `wordsFor` that means "run the same step again". */
const TRY_AGAIN = "Try again";
const START_AGAIN = "Start again";
const NEW_WEIGHT = "See the new weight";

/**
 * Says what went wrong with a step in plain words and gives the one button
 * that fits. It shows nothing while there is no failure, so a screen can
 * always place it at the top of its words.
 */
export function FailureCard() {
  const { practice, state } = usePractice();
  const { failure, plan } = state;
  if (failure === null || practice === null) return null;

  const words = wordsFor(failure);

  const press = () => {
    if (failure.fee !== null) {
      void practice.agreeToFee();
      return;
    }
    // A step that did not finish is read again before it is sent again, so repeating it cannot pay twice.
    if (failure.unclear || words.button === TRY_AGAIN) {
      void practice.retry();
      return;
    }
    if (words.button === NEW_WEIGHT) askForNewReading();
    const startOver = words.button === START_AGAIN && plan === null;
    if (startOver) practice.forget();
    else practice.dismiss();
  };

  return (
    <div className="pr-failure" role="alert">
      <h2 className="pr-failure-title">{words.title}</h2>
      <p className="pr-failure-line">{words.line}</p>
      {failure.message !== "" && (
        <details className="pr-failure-details">
          <summary>What it said</summary>
          <p>{failure.message}</p>
        </details>
      )}
      <div className="pr-failure-buttons">
        <button type="button" className="btn btn-main" onClick={press}>
          {words.button}
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => practice.dismiss()}>
          Close
        </button>
      </div>
    </div>
  );
}
