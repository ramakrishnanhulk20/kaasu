"use client";

import { useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import type { Shop } from "@kaasu/client";
import { loadLive } from "../_chain/connect";
import { grams4 } from "../_chain/figures";
import { useReading } from "../_chain/useReading";
import { PoolBar } from "./PoolBar";
import "./shop.css";

/** The shape of a public account address, before the library has loaded to check its end letters. */
const SHAPE = /^G[A-Z2-7]{55}$/;
const SHAPE_ERROR = "That is not an address. A shop's address has 56 characters and starts with G.";
const UNCHECKED_ERROR = "The address could not be checked just now. Try again.";

type Verdict = "yes" | "no" | "unchecked";

/**
 * Exactly a public account address and nothing else. The library's own parser
 * decides, and the address must come back written the same way it went in, so
 * a contract address, a longer key or anything with extra letters is turned away.
 */
async function check(text: string): Promise<Verdict> {
  if (!SHAPE.test(text)) return "no";
  let live: Awaited<ReturnType<typeof loadLive>>;
  try {
    live = await loadLive();
  } catch {
    return "unchecked";
  }
  try {
    return live.Keypair.fromPublicKey(text).publicKey() === text ? "yes" : "no";
  } catch {
    return "no";
  }
}

/**
 * Any shop's book, read from the network. Only ever a read: the address goes
 * into the link so a look can be shared, and nothing is sent from here.
 */
export function Lookup({ demo }: { demo: string }) {
  const base = useId();
  const [text, setText] = useState(demo);
  const [address, setAddress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = async (value: string, writeLink: boolean) => {
    const verdict = await check(value);
    if (verdict !== "yes") {
      setAddress(null);
      setError(verdict === "no" ? SHAPE_ERROR : UNCHECKED_ERROR);
      return;
    }
    setError(null);
    setAddress(value);
    if (writeLink) window.history.replaceState(window.history.state, "", `${window.location.pathname}?shop=${value}`);
  };

  // The link may carry an address. It goes through the very same check as a typed one.
  // This runs once per page load, so `open`, which is made again on every render, is left out of the list on purpose.
  useEffect(() => {
    const found = new URLSearchParams(window.location.search).getAll("shop");
    if (found.length === 0) {
      void open(demo, false);
      return;
    }
    const first = found[0] ?? "";
    setText(first);
    if (found.length > 1) {
      setError(SHAPE_ERROR);
      return;
    }
    void open(first, false);
  }, [demo]);

  const book = useReading<Shop>(
    `lookup:${address ?? ""}`,
    (net, live) => live.getShop(net, live.deployment.contracts, address ?? ""),
    address !== null,
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void open(text, true);
  };

  const shop = book.value;
  const empty = shop !== null && shop.free === 0n && shop.reserved === 0n && shop.owed === 0n && shop.openPlans === 0;

  return (
    <section className="sp-look" aria-labelledby={`${base}-title`}>
      <h2 id={`${base}-title`} className="sp-heading">
        Look at any shop
      </h2>
      <form className="sp-look-form" onSubmit={submit} noValidate>
        <div className="sp-look-field">
          <label htmlFor={`${base}-address`} className="sp-look-label">
            Shop address
          </label>
          <input
            id={`${base}-address`}
            className="sp-input"
            type="text"
            name="shop"
            value={text}
            onChange={(event) => setText(event.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={error !== null}
            aria-describedby={`${base}-hint${error === null ? "" : ` ${base}-error`}`}
          />
        </div>
        <button type="submit" className="sp-btn" data-kind="ink">
          Open its book
        </button>
      </form>
      <p id={`${base}-hint`} className="sp-small">
        56 characters, starts with G.
      </p>
      {error !== null && (
        <p id={`${base}-error`} className="sp-look-error" role="alert">
          {error}
        </p>
      )}

      {address !== null && (
        <div className="sp-look-result" role="status">
          {shop === null ? (
            book.failed ? (
              <p className="sp-note">
                The book did not load.{" "}
                <button type="button" className="sp-again" onClick={book.again}>
                  Read it again
                </button>
              </p>
            ) : (
              <p className="sp-note">Reading the shop&apos;s book from the network.</p>
            )
          ) : empty ? (
            <p className="sp-look-line">No bonus pool and no plans at this address.</p>
          ) : (
            <>
              <PoolBar promised={shop.reserved} free={shop.free} />
              <p className="sp-look-line">
                {shop.openPlans} open {shop.openPlans === 1 ? "plan" : "plans"}, {grams4(shop.owed)} grams owed to families.
              </p>
            </>
          )}
          {shop !== null && book.failed && book.minutesOld >= 2 && (
            <p className="sp-small">
              Read {book.minutesOld} minutes ago.{" "}
              <button type="button" className="sp-again" onClick={book.again}>
                Read it again
              </button>
            </p>
          )}
          <a className="sp-link" href={`https://stellar.expert/explorer/testnet/account/${address}`} target="_blank" rel="noopener noreferrer">
            Open on the network
          </a>
        </div>
      )}
    </section>
  );
}
