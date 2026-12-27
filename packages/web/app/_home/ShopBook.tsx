"use client";

import { getPlan, getShop } from "@kaasu/client";
import type { Plan, Shop } from "@kaasu/client";
import { useState } from "react";
import { deployment } from "../_chain/deployment";
import { demoShop } from "../_chain/demoShop";
import { grams4 } from "../_chain/figures";
import { useReading } from "../_chain/useReading";
import { useNear } from "./useNear";

const MOST_MORE = 9;

type Book = { shop: Shop; plans: Plan[] };

/** The part that is new: a shop can only promise bonus gold it has already put in, so its pool shows whether it is sound. */
export function ShopBook() {
  const [card, near] = useNear<HTMLElement>();
  const [more, setMore] = useState(0);

  const book = useReading<Book>(
    "book",
    async (net) => {
      const { contracts } = deployment;
      const [shop, plans] = await Promise.all([
        getShop(net, contracts, demoShop.shop),
        Promise.all(demoShop.families.map((family) => getPlan(net, contracts, family.address, family.plan))),
      ]);
      return { shop, plans };
    },
    near,
  );

  return (
    <article ref={card} className="how-card how-shop reveal" aria-labelledby="how-shop-title">
      <div>
        <p className="how-shop-label">The part that is new</p>
        <h3 id="how-shop-title" className="how-shop-title">
          A shop can only promise gold it has already put in.
        </h3>
        <p className="how-shop-text">
          The bonus comes first, in gold, into a pool. Every new family reserves its share. When the pool is empty, the
          contract lets nobody else sign up. A shop that lives off new customers' money cannot fill it, so look at the
          pool before you join.
        </p>
        <div className="how-stepper">
          <p className="how-stepper-text">
            {more === 1 ? "If 1 more family signs up" : `If ${more} more families sign up`}
          </p>
          <div className="how-stepper-buttons">
            <button
              type="button"
              className="how-step"
              aria-label="One family fewer"
              aria-disabled={more === 0}
              onClick={() => setMore((now) => Math.max(0, now - 1))}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M3 9h12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              className="how-step"
              aria-label="One family more"
              aria-disabled={more === MOST_MORE}
              onClick={() => setMore((now) => Math.min(MOST_MORE, now + 1))}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M3 9h12M9 3v12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <div className="how-book">
        <div className="how-book-head">
          <h4 className="how-book-name">Demo shop</h4>
          <a
            className="how-book-link"
            href={`https://stellar.expert/explorer/testnet/account/${demoShop.shop}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open on the network
          </a>
        </div>
        <p className="how-small">Opened by us for this page. The families are test accounts.</p>

        {book.value !== null ? (
          <Open book={book.value} more={more} />
        ) : book.failed ? (
          <p className="how-note">
            The book did not load.{" "}
            <button type="button" className="how-again" onClick={book.again}>
              Read it again
            </button>
          </p>
        ) : (
          <p className="how-note">Reading the shop's book from the network.</p>
        )}

        {book.value !== null && book.failed && book.minutesOld >= 2 && (
          <p className="how-small">
            Read {book.minutesOld} minutes ago.{" "}
            <button type="button" className="how-again" onClick={book.again}>
              Read it again
            </button>
          </p>
        )}
      </div>
    </article>
  );
}

/** The pool, the line about room, the families and the foot. The stepper is plain arithmetic on what the network said. */
function Open({ book, more }: { book: Book; more: number }) {
  const { shop, plans } = book;
  const bonus = demoShop.bonusGrams;
  const room = Number(shop.free / bonus);
  const over = more > room;
  const added = BigInt(Math.min(more, room)) * bonus;
  const promised = shop.reserved + added;
  const free = shop.free - added;
  const pool = shop.free + shop.reserved;
  const share = (part: bigint) => (pool === 0n ? 0 : Number((part * 10_000n) / pool) / 100);
  const left = room - more;

  return (
    <>
      {/* A new key on every press past the room lets the shake play each time. */}
      <div key={over ? more : 0} className="how-pool" data-over={over} aria-hidden="true">
        <span className="how-pool-reserved" style={{ width: `${share(shop.reserved)}%` }} />
        <span className="how-pool-added" style={{ width: `${share(added)}%` }} />
      </div>
      <div className="how-pool-labels">
        <span>{grams4(promised)} g promised</span>
        <span>{grams4(free)} g still free</span>
      </div>

      <p className="how-pool-line" role="status" aria-live="polite" data-over={over}>
        {over
          ? `New family ${room + 1} is turned away. The pool is empty.`
          : `Room for ${left} more ${left === 1 ? "family" : "families"}.`}
      </p>

      <ul className="how-families">
        {plans.map((plan, index) => {
          const months = plan.terms.months;
          return (
            <li key={demoShop.families[index]?.address ?? index} className="how-family">
              <span className="how-family-name">Family {index + 1}</span>
              <span className="how-dots" role="img" aria-label={`${plan.paid} of ${months} months paid`}>
                {Array.from({ length: months }, (_, month) => (
                  <span key={month} className="how-dot" data-paid={month < plan.paid} />
                ))}
              </span>
              <span className="how-family-grams">{grams4(plan.grams)} g</span>
            </li>
          );
        })}
      </ul>

      <p className="how-book-foot">Owed to families: {grams4(shop.owed)} g. Every gram of it is in the vault.</p>
    </>
  );
}
