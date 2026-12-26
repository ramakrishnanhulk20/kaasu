"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Demo, EMPTY_STATE, grams7, pricePerOunce } from "./flow";
import type { Coin, DemoState, Failure } from "./flow";

const MONTHS = [1, 2, 3];
const CARD = "rounded-xl border border-line bg-card p-6";

export default function Lab() {
  const [demo, setDemo] = useState<Demo | null>(null);
  const started = useRef(false);

  const begin = useCallback(() => {
    const next = new Demo();
    setDemo(next);
    void next.prepare();
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin();
  }, [begin]);

  const subscribe = useCallback((listener: () => void) => demo?.subscribe(listener) ?? (() => {}), [demo]);
  const state = useSyncExternalStore(
    subscribe,
    () => demo?.state ?? EMPTY_STATE,
    () => EMPTY_STATE,
  );
  const act = () => void demo?.act();
  const retry = () => void demo?.retry();

  return (
    <main className="mx-auto w-full max-w-[640px] px-6 pt-16 pb-24">
      <p className="text-sm text-muted">Early demo on Stellar's test network. The dollars and the gold are stand-ins.</p>
      <h1 className="mt-4 text-[32px] leading-[1.1] font-bold min-[480px]:text-[40px]">
        Save for gold. Keep it if the shop shuts.
      </h1>
      <p className="mt-4 text-lg">
        You are a family saving with a jeweller. Pay three months, then see what happens when the jeweller closes.
      </p>

      <div className="mt-10 grid grid-cols-3 gap-4">
        {MONTHS.map((month) => (
          <CoinView key={month} month={month} coin={state.coins[month - 1]} />
        ))}
      </div>

      <p className="mt-8 text-[28px] leading-tight font-bold tabular-nums">{`Your gold: ${grams7(state.saved)} grams`}</p>
      {state.priceStandsStill && (
        <p className="mt-2 text-sm text-muted">The gold market is closed right now, so every coin has the same price.</p>
      )}

      <div className="mt-8 flex flex-col gap-4">
        <Action state={state} act={act} retry={retry} startAgain={begin} />
      </div>

      {state.log.length > 0 && (
        <section className="mt-12">
          <h2 className="text-base font-semibold">What happened on the network</h2>
          <ol className="mt-3 space-y-2 text-sm">
            {state.log.map((entry) => (
              <li key={entry.link} className="flex justify-between gap-4">
                <span>{entry.step}</span>
                <a href={entry.link} target="_blank" rel="noopener noreferrer" className="underline">
                  See it on the network
                </a>
              </li>
            ))}
          </ol>
        </section>
      )}

      <p className="sr-only" role="status" aria-live="polite">
        {announcement(state)}
      </p>
    </main>
  );
}

function CoinView({ month, coin }: { month: number; coin: Coin | undefined }) {
  const circle = "flex size-[60px] items-center justify-center rounded-full border-2 text-2xl font-semibold min-[480px]:size-[72px]";
  return (
    <div className="flex min-w-0 flex-col items-center text-center text-sm break-words tabular-nums">
      {coin === undefined ? (
        <div aria-hidden="true" className={`${circle} border-dashed border-line text-muted`}>
          {month}
        </div>
      ) : (
        <div aria-hidden="true" className={`coin-fill ${circle} border-gold-edge bg-gold text-ink`}>
          {month}
        </div>
      )}
      <p className="mt-2">{`Month ${month}`}</p>
      {coin !== undefined && <p>{`${grams7(coin.grams)} g`}</p>}
      {coin?.price != null && <p>{pricePerOunce(coin.price)}</p>}
    </div>
  );
}

function Action({
  state,
  act,
  retry,
  startAgain,
}: {
  state: DemoState;
  act: () => void;
  retry: () => void;
  startAgain: () => void;
}) {
  const { coins, refusal, home, busy, failure } = state;

  if (home !== null) {
    return (
      <section className={`${CARD} border-l-4 border-l-gold`}>
        <h2 className="text-2xl font-bold">Your gold is home.</h2>
        <dl className="mt-4 space-y-2 text-lg tabular-nums">
          <div className="flex flex-wrap justify-between gap-x-4">
            <dt>In your own account</dt>
            <dd>{`${grams7(home.family)} grams`}</dd>
          </div>
          <div className="flex flex-wrap justify-between gap-x-4">
            <dt>In the shop's account</dt>
            <dd>{`${grams7(home.shop)} grams`}</dd>
          </div>
        </dl>
        <p className="mt-4 text-sm text-muted">Both figures were just read from the network.</p>
        {home.link !== null && (
          <p className="mt-4">
            <a href={home.link} target="_blank" rel="noopener noreferrer" className="underline">
              See it arrive
            </a>
          </p>
        )}
        <button type="button" onClick={startAgain} className="mt-4 cursor-pointer py-2 underline">
          Start again
        </button>
      </section>
    );
  }

  const month = coins.length + 1;
  const stage = refusal !== null ? "refused" : coins.length >= MONTHS.length ? "shut" : "pay";
  const working = busy !== null;

  let text: ReactNode;
  let line: string | null = null;
  if (stage === "pay") {
    if (month === 1) line = "In this demo a month lasts 10 seconds.";
    text = `Pay month ${month}: 100 dollars`;
    if (busy?.what === "account") {
      text = "Getting your test account ready...";
      line = "About 15 seconds, the first time only.";
    } else if (busy?.what === "paying") {
      text = `Paying month ${busy.month}...`;
    } else if (busy?.what === "countdown") {
      text = <Countdown month={busy.month} dueAtMs={busy.dueAtMs} />;
    }
  } else if (stage === "shut") {
    text = working ? "The shop is trying to take your gold..." : "The shop tries to take it";
  } else {
    text = working ? "Bringing your gold home..." : "Take my gold home";
  }

  return (
    <>
      {stage === "shut" && (
        <section className={CARD}>
          <h2 className="text-xl font-semibold">Then the jeweller shuts.</h2>
          <p className="mt-2 text-base">The owner still has the shop's key and wants your gold.</p>
        </section>
      )}
      {refusal !== null && (
        <section className={`${CARD} border-l-4 border-l-alarm`}>
          <h2 className="text-2xl font-bold">Refused.</h2>
          <p className="mt-2 text-base">
            {`The shop signed a transfer of all ${grams7(refusal.grams)} grams to itself. The Stellar network turned it down, because the shop cannot sign for your plan.`}
          </p>
          <p className="mt-4 text-base">
            <a href={refusal.link} target="_blank" rel="noopener noreferrer" className="underline">
              See the refusal on the network
            </a>
          </p>
        </section>
      )}
      {failure !== null ? (
        <ErrorCard failure={failure} retry={retry} startAgain={startAgain} />
      ) : (
        <div>
          <ActionButton working={working} onClick={act}>
            {text}
          </ActionButton>
          {line !== null && <p className="mt-3 text-sm text-muted">{line}</p>}
        </div>
      )}
    </>
  );
}

function ErrorCard({ failure, retry, startAgain }: { failure: Failure; retry: () => void; startAgain: () => void }) {
  return (
    <section className={`${CARD} border-l-4 border-l-alarm`}>
      <h2 className="text-lg font-semibold">That did not go through.</h2>
      {failure.reason !== null ? (
        <p className="mt-2 text-base">{failure.reason}</p>
      ) : (
        <>
          <p className="mt-2 text-base">The test network did not answer as expected.</p>
          <p className="mt-2 text-xs break-words text-muted">{failure.message}</p>
        </>
      )}
      <div className="mt-4">
        <ActionButton working={false} onClick={failure.startAgain ? startAgain : retry}>
          {failure.startAgain ? "Start again" : "Try again"}
        </ActionButton>
      </div>
    </section>
  );
}

// aria-disabled instead of disabled, so the keyboard focus stays on the button while it works.
function ActionButton({ working, onClick, children }: { working: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-disabled={working}
      onClick={working ? undefined : onClick}
      className={`flex min-h-14 w-full items-center justify-center gap-3 rounded-lg bg-green px-4 py-2 text-center text-lg font-semibold text-white outline-offset-2 focus-visible:outline-[3px] focus-visible:outline-gold ${
        working ? "cursor-not-allowed opacity-70" : "cursor-pointer hover:bg-green-hover"
      }`}
    >
      {working && (
        <span
          aria-hidden="true"
          className="size-4 shrink-0 rounded-full border-2 border-white/40 border-t-white motion-safe:animate-spin"
        />
      )}
      <span>{children}</span>
    </button>
  );
}

function Countdown({ month, dueAtMs }: { month: number; dueAtMs: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(1, Math.ceil((dueAtMs - now) / 1000));
  return `Month ${month} starts in ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}

/** What a screen reader hears. It names the step, not the ticking seconds, so it speaks once per change. */
function announcement(state: DemoState): string {
  const { failure, home, refusal, busy, coins } = state;
  if (failure !== null) return "That did not go through.";
  if (home !== null) return "Your gold is home.";
  if (busy?.what === "account") return "Getting your test account ready.";
  if (busy?.what === "paying") return `Paying month ${busy.month}.`;
  if (busy?.what === "countdown") return `Waiting for month ${busy.month} to start.`;
  if (busy?.what === "shop") return "The shop is trying to take your gold.";
  if (busy?.what === "home") return "Bringing your gold home.";
  if (refusal !== null) return "Refused. The network turned the shop down.";
  if (coins.length >= MONTHS.length) return "Three months paid. Then the jeweller shuts.";
  if (coins.length > 0) return `Month ${coins.length} paid.`;
  return "";
}
