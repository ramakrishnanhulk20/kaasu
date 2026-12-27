"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { grams4 } from "../_chain/figures";
import { useReading } from "../_chain/useReading";
import "./trust.css";

const AGE_CHECK_MS = 20_000;

/** The width of a bar as a share of the longer one, so both bars use one scale. */
function share(part: bigint, scale: bigint): string {
  return scale === 0n ? "0%" : `${Number((part * 10_000n) / scale) / 100}%`;
}

function Tick() {
  return (
    <svg className="trust-tick" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M4 10.5l4 4 8-9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** `planContract` comes from the page's server side, so the link needs no library. */
export function Books({ planContract }: { planContract: string }) {
  const books = useReading("books", (net, live) => live.totals(net, live.deployment.contracts));
  const root = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [clock, setClock] = useState(0);

  // The bars grow the first time the books come into view, and never again.
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) {
      setSeen(true);
      return;
    }
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setSeen(true);
        watcher.disconnect();
      },
      { threshold: 0.3 },
    );
    watcher.observe(node);
    return () => watcher.disconnect();
  }, []);

  // A tab left in the background stops refreshing, so the age is also counted here.
  useEffect(() => {
    if (books.value !== null) setReadAt(Date.now());
  }, [books.value]);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), AGE_CHECK_MS);
    return () => clearInterval(timer);
  }, []);

  const value = books.value;
  const countedAge = readAt === null ? 0 : Math.max(0, Math.floor((clock - readAt) / 60_000));
  const age = Math.max(books.failed ? books.minutesOld : 0, countedAge);

  let title = "Reading the books from the network.";
  if (value !== null) title = age >= 2 ? `The books, added up ${age} minutes ago` : "The books, added up just now";
  else if (books.failed) title = "The books did not load.";

  let owedAndPooled = 0n;
  let scale = 0n;
  let verdict = "";
  let status = "";
  if (value !== null) {
    owedAndPooled = value.owed + value.pooled;
    scale = owedAndPooled > value.held ? owedAndPooled : value.held;
    if (value.held === owedAndPooled) verdict = "It adds up, to the last decimal.";
    else if (value.held > owedAndPooled) verdict = "There is more gold than the contract owes.";
    else verdict = "It does not add up. Do not pay in.";
    status = `The contract owes ${grams4(owedAndPooled)} g and holds ${grams4(value.held)} g. ${verdict}`;
  } else if (books.failed) {
    status = "The books did not load.";
  }

  return (
    <div className="trust-books reveal" ref={root} data-seen={seen}>
      <div className="trust-books-head">
        <p className="trust-books-title" data-plain={value === null && books.failed}>
          {title}
        </p>
        {books.failed && (
          <button type="button" className="text-button" onClick={books.again}>
            Read it again
          </button>
        )}
      </div>

      <div className="trust-gauge">
        <div className="trust-gauge-head">
          <p className="trust-label">What the contract owes</p>
          <p className="trust-figure">{value !== null && `${grams4(owedAndPooled)} g`}</p>
        </div>
        <div className="trust-bar" aria-hidden="true">
          {value !== null && <span className="trust-seg" data-kind="owed" style={{ "--w": share(value.owed, scale) } as CSSProperties} />}
          {value !== null && value.pooled > 0n && (
            <span className="trust-seg" data-kind="pooled" style={{ "--w": share(value.pooled, scale) } as CSSProperties} />
          )}
        </div>
      </div>

      <div className="trust-gauge">
        <div className="trust-gauge-head">
          <p className="trust-label">What the contract holds</p>
          <p className="trust-figure">{value !== null && `${grams4(value.held)} g`}</p>
        </div>
        <div className="trust-bar" aria-hidden="true">
          {value !== null && <span className="trust-seg" data-kind="held" style={{ "--w": share(value.held, scale) } as CSSProperties} />}
        </div>
      </div>

      <p className="trust-verdict">
        {value !== null && value.held === owedAndPooled && <Tick />}
        {verdict}
      </p>

      <p className="trust-key">
        <span>
          {value !== null && `Owed to families ${grams4(value.owed)} g, in shops' bonus pools ${grams4(value.pooled)} g.`}
        </span>
        <a href={`https://stellar.expert/explorer/testnet/contract/${planContract}`} target="_blank" rel="noopener noreferrer">
          Ask the contract yourself
        </a>
      </p>

      <p className="sr-only-live" role="status">
        {status}
      </p>
    </div>
  );
}
