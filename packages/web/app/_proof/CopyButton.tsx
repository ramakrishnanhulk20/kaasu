"use client";

import { useEffect, useRef, useState } from "react";

type Outcome = "idle" | "copied" | "failed";

const SHOWN_MS = 2000;

/** The old way, for a page that is not allowed to use the clipboard directly. */
function copyThroughSelection(text: string): boolean {
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
  }
}

/**
 * A 44 px button that copies one piece of text and says "Copied" for two seconds.
 * It stays out of sight until the page is awake, because without a script it could do nothing.
 */
export function CopyButton({ text, what, tone = "paper" }: { text: string; what: string; tone?: "paper" | "stage" }) {
  const [awake, setAwake] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>("idle");
  const timer = useRef(0);

  useEffect(() => {
    setAwake(true);
    return () => window.clearTimeout(timer.current);
  }, []);

  async function copy() {
    let done = false;
    try {
      await navigator.clipboard.writeText(text);
      done = true;
    } catch {
      done = copyThroughSelection(text);
    }
    setOutcome(done ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOutcome("idle"), SHOWN_MS);
  }

  const label = outcome === "copied" ? "Copied" : outcome === "failed" ? "Not copied" : "Copy";
  return (
    <>
      <button type="button" className="proof-copy" data-tone={tone} data-awake={awake} data-outcome={outcome} onClick={copy} aria-label={`${label} ${what}`}>
        {label}
      </button>
      <span role="status" className="proof-sr">
        {outcome === "copied" ? `Copied ${what}` : outcome === "failed" ? `Could not copy ${what}` : ""}
      </span>
    </>
  );
}
