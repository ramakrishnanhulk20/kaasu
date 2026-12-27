"use client";

import type { Network } from "@kaasu/client";
import type { Keypair } from "@stellar/stellar-sdk";
import { useRef, useState } from "react";
import { connect, loadLive } from "../_chain/connect";
import { grams4 } from "../_chain/figures";
import { useReading } from "../_chain/useReading";
import type { Live } from "../_chain/useReading";
import { useNear } from "./useNear";

type Phase = "rest" | "making" | "trying" | "refused" | "failed" | "strange";

const BOLTS = Array.from({ length: 8 }, (_, index) => index * 45);

/** A vault the visitor may try to rob. Every press sends a real request to the test network, and the network says no. */
export function StealCard() {
  const [card, near] = useNear<HTMLElement>();
  const vault = useReading("vault", (net, live) => live.totals(net, live.deployment.contracts), near);

  const [phase, setPhase] = useState<Phase>("rest");
  const [reading, setReading] = useState(false);
  const [asked, setAsked] = useState<bigint | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [tries, setTries] = useState(0);

  // The thief is made on the first press, kept for the visit, and never shown or stored.
  const thief = useRef<Keypair | null>(null);
  const account = useRef<Promise<Network> | null>(null);
  const running = useRef(false);

  const openAccount = (live: Live, key: Keypair): Promise<Network> => {
    account.current ??= (async () => {
      const net = await connect();
      await live.fund(net, key.publicKey());
      await live.openGoldLine(net, live.deployment.contracts, key);
      return net;
    })().catch((error: unknown) => {
      account.current = null;
      throw error;
    });
    return account.current;
  };

  const press = async () => {
    if (running.current) return;
    running.current = true;
    // Kept outside the try so the catch can tell a network refusal from a library that never loaded.
    let live: Live | null = null;
    try {
      if (account.current === null) setPhase("making");
      else setReading(true);
      live = await loadLive();
      thief.current ??= live.Keypair.random();
      const key = thief.current;
      const net = await openAccount(live, key);
      const { contracts } = live.deployment;
      // The amount is read just before the try, so the request asks for what the vault holds at that moment.
      const { held } = await live.totals(net, contracts);
      setAsked(held);
      setReading(false);
      setPhase("trying");
      const refusal = await live.tryToTakeGold(net, contracts, key, held);
      setLink(live.txLink(refusal.hash));
      setTries((count) => count + 1);
      setPhase("refused");
    } catch (error) {
      setReading(false);
      // With a hash the request did reach the network and was not refused as expected.
      // The page must then never claim that nothing was taken.
      const hash = live !== null && error instanceof live.TxError ? error.hash : undefined;
      if (hash !== undefined && live !== null) setLink(live.txLink(hash));
      setPhase(hash === undefined ? "failed" : "strange");
    } finally {
      running.current = false;
    }
  };

  const working = phase === "making" || phase === "trying" || reading;
  const words = wordsFor(phase, asked === null ? "" : `${grams4(asked)} grams`);
  const announce =
    phase === "refused"
      ? "Refused. The network turned you down: the vault did not sign."
      : phase === "failed" || phase === "strange"
        ? words.line
        : phase === "rest"
          ? ""
          : `${words.button}. ${words.line}`;

  return (
    <article ref={card} className="how-card how-steal reveal" aria-labelledby="how-steal-title">
      <div className="how-vault" data-phase={phase}>
        <p className="how-gold-label">The vault, right now</p>
        <div className="how-vault-figure">
          {vault.value !== null ? (
            <p className="how-vault-number how-display">{grams4(vault.value.held)} g</p>
          ) : vault.failed ? (
            <p className="how-vault-wait">
              The vault did not load.{" "}
              <button type="button" className="text-button" onClick={vault.again}>
                Read it again
              </button>
            </p>
          ) : (
            <p className="how-vault-wait">Reading the vault from the network.</p>
          )}
          {phase === "refused" && (
            <p key={tries} className="how-stamp how-display" aria-hidden="true">
              Refused.
            </p>
          )}
        </div>
        <p className="how-vault-sub">of test gold, saved by families and shops, all in one contract.</p>
        {vault.value !== null && vault.failed && vault.minutesOld >= 2 && (
          <p className="how-vault-sub">
            Read {vault.minutesOld} minutes ago.{" "}
            <button type="button" className="text-button" onClick={vault.again}>
              Read it again
            </button>
          </p>
        )}

        <svg className="how-door" viewBox="-100 -100 200 200" width="180" height="180" aria-hidden="true" focusable="false">
          <circle r="88" fill="var(--slat)" stroke="var(--slat-edge)" strokeWidth="10" />
          {BOLTS.map((angle) => (
            <rect
              key={angle}
              x="-5"
              y="-76"
              width="10"
              height="18"
              rx="3"
              fill="var(--stage-metal)"
              stroke="var(--slat-edge)"
              strokeWidth="2"
              transform={`rotate(${angle})`}
            />
          ))}
          <g className="how-wheel">
            <circle r="46" fill="var(--stage-metal)" stroke="var(--slat-edge)" strokeWidth="4" />
            {[0, 90, 180, 270].map((angle) => (
              <g key={angle} transform={`rotate(${angle})`}>
                <rect x="-3" y="-44" width="6" height="26" rx="3" fill="var(--stage-glow)" />
                <circle cy="-44" r="6" fill="var(--stage-glow)" />
              </g>
            ))}
            <circle r="16" fill="var(--slat)" />
            <circle cy="-3" r="5.5" fill="var(--gold)" />
            <path d="M-3 0 L3 0 L5 10 L-5 10 Z" fill="var(--gold)" />
          </g>
        </svg>
      </div>

      <div>
        <button
          type="button"
          className="btn btn-main how-try"
          // aria-disabled and not disabled, so keyboard focus stays on the button while it works.
          aria-disabled={working}
          onClick={working ? undefined : () => void press()}
        >
          <span>{words.button}</span>
          {working ? (
            <span className="spinner" aria-hidden="true" />
          ) : (
            <svg className="arrow" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M4 10h11M11 5l5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </button>
        <p className="how-line">
          {words.line}
          {phase === "refused" && link !== null && (
            <a href={link} target="_blank" rel="noopener noreferrer">
              See the refusal
            </a>
          )}
          {phase === "strange" && link !== null && (
            <a href={link} target="_blank" rel="noopener noreferrer">
              Look it up
            </a>
          )}
        </p>
        <div className="how-tally">
          {tries > 0 && (
            <>
              <Tally count={tries} />
              <span>{tries === 1 ? "1 try, 0 grams taken" : `${tries} tries, 0 grams taken`}</span>
            </>
          )}
        </div>
      </div>

      <div className="how-steal-bottom">
        <h3 id="how-steal-title" className="how-card-title">
          Try to rob it
        </h3>
        <p className="how-card-text">The shop has no key to this gold. Neither do we.</p>
      </div>

      <p className="sr-only-live" role="status" aria-live="polite">
        {announce}
      </p>
    </article>
  );
}

function wordsFor(phase: Phase, grams: string): { button: string; line: string } {
  switch (phase) {
    case "making":
      return { button: "Making your account", line: "About 10 seconds, the first time only." };
    case "trying":
      return { button: `Asking for ${grams}`, line: "Signed by you, sent to the network." };
    case "refused":
      return { button: "Try again", line: "The network turned you down: the vault did not sign. " };
    case "failed":
      return { button: "Try again", line: "The test network did not answer. Nothing was taken." };
    case "strange":
      return { button: "Try again", line: "That was not a plain refusal, so we do not know yet what happened. " };
    default:
      return { button: "Try to take it all", line: "You get a fresh account. Ask the network for everything." };
  }
}

const STROKE_STEP = 7;
const GROUP_GAP = 8;
const FULL_GROUP = 4 * STROKE_STEP + 6;

/** Tally strokes in groups of five, the fifth one crossing the other four. Stops at 25 strokes so the row never outgrows the card. */
function Tally({ count }: { count: number }) {
  const shown = Math.min(count, 25);
  const groups = Math.ceil(shown / 5);
  const lastStrokes = shown - (groups - 1) * 5;
  const lastWidth = lastStrokes === 5 ? FULL_GROUP : 6 + (lastStrokes - 1) * STROKE_STEP;
  const width = (groups - 1) * (FULL_GROUP + GROUP_GAP) + lastWidth;
  return (
    <svg className="how-tally-marks" width={width} height="22" viewBox={`0 0 ${width} 22`} aria-hidden="true" focusable="false">
      {Array.from({ length: groups }, (_, group) => {
        const inGroup = Math.min(5, shown - group * 5);
        const left = group * (FULL_GROUP + GROUP_GAP);
        return (
          <g key={group} stroke="var(--gold)" strokeWidth="2.2" strokeLinecap="round">
            {Array.from({ length: Math.min(inGroup, 4) }, (_, stroke) => (
              <line key={stroke} x1={left + 3 + stroke * STROKE_STEP} y1="2" x2={left + 3 + stroke * STROKE_STEP} y2="20" />
            ))}
            {inGroup === 5 && <line x1={left} y1="17" x2={left + FULL_GROUP} y2="5" />}
          </g>
        );
      })}
    </svg>
  );
}
