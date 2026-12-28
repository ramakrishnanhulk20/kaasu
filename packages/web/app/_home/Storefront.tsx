"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import type { AnimationEvent, CSSProperties } from "react";
import "./street.css";

export type Shop = {
  id: string;
  name: string;
  place: string;
  shut: string;
  whatHappened: string;
  saversGot: string;
  caution: string | null;
  note: string | null;
  grams: string;
  bought: string;
  news: { label: string; href: string };
  replay: string;
  replayed: string;
};

/** How a shutter comes on stage. A number is the delay of its fall in seconds. */
type Entrance = "none" | "waiting" | "done" | number;

const STAGGER_S = 0.13;
const FALL_S = 0.8;

/**
 * The six shops in a grid. Before scripts run, and with reduced motion, every
 * shutter is simply down. With motion, each stands open and empty until it
 * comes into view, and shops that come into view together fall one after another.
 */
export function Street({ shops }: { shops: Shop[] }) {
  const [entrances, setEntrances] = useState<Entrance[]>(() => shops.map(() => "none"));
  const list = useRef<HTMLUListElement>(null);

  useLayoutEffect(() => {
    const street = list.current;
    if (street === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const items = [...street.children];
    const timers: number[] = [];
    setEntrances(items.map(() => "waiting"));
    const watcher = new IntersectionObserver(
      (entries) => {
        const arrived = entries
          .filter((entry) => entry.isIntersecting)
          .map((entry) => items.indexOf(entry.target))
          .sort((a, b) => a - b);
        if (arrived.length === 0) return;
        for (const index of arrived) watcher.unobserve(items[index] as Element);
        const change = (to: (order: number) => Entrance) =>
          setEntrances((now) => now.map((entrance, index) => (arrived.includes(index) ? to(arrived.indexOf(index)) : entrance)));
        change((order) => order * STAGGER_S);
        timers.push(window.setTimeout(() => change(() => "done"), (arrived.length * STAGGER_S + FALL_S + 0.2) * 1000));
      },
      { rootMargin: "0px 0px -20% 0px" },
    );
    for (const item of items) watcher.observe(item);
    return () => {
      watcher.disconnect();
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [shops.length]);

  return (
    <ul ref={list} className="street-grid">
      {shops.map((shop, index) => {
        const entrance = entrances[index] ?? "none";
        const falling = typeof entrance === "number";
        return (
          <li
            key={shop.id}
            className="street-item"
            data-entrance={falling ? "falling" : entrance}
            style={falling ? ({ "--delay": `${entrance}s` } as CSSProperties) : undefined}
          >
            <Storefront shop={shop} />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * One shop front. The sign and the shutter are the button. What the shop holds
 * sits behind them and cannot be reached, by keys or by a screen reader, while
 * the shutter is down.
 */
function Storefront({ shop }: { shop: Shop }) {
  const [open, setOpen] = useState(false);
  const [lowering, setLowering] = useState(false);
  const base = useId();
  const buttonId = `${base}-front`;
  const panelId = `${base}-inside`;

  const press = () => {
    setLowering(open);
    setOpen(!open);
  };
  const lowered = (event: AnimationEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) setLowering(false);
  };

  return (
    <div className="shop" data-open={open} data-lowering={lowering}>
      <h3 className="shop-heading">
        <button
          id={buttonId}
          type="button"
          className="shop-front"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={press}
        >
          <span className="shop-sign" style={{ "--chars": shop.name.length } as CSSProperties}>
            <span className="shop-name">{shop.name}</span>
            <span className="shop-place">{shop.place}</span>
          </span>
          <span className="shop-shutter" onAnimationEnd={lowered}>
            <span className="shop-slats" />
            <span className="shop-paint">
              <span className="shop-shut">Shut</span>
              <span className="shop-when">{shop.shut}</span>
            </span>
            <span className="shop-hint">
              Lift the shutter
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path
                  d="M7 11.5V3M3.2 6.6 7 2.8l3.8 3.8"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="shop-foot">
              <span className="shop-handle" />
            </span>
          </span>
        </button>
      </h3>

      <div id={panelId} role="region" aria-labelledby={buttonId} className="shop-inside" data-lenis-prevent inert={!open} aria-hidden={!open}>
        <p>{shop.whatHappened}</p>
        <p>Savers got: {shop.saversGot}</p>
        <hr className="shop-rule" />
        <div className="shop-figures">
          <p>
            <span className="shop-figure">{shop.grams}</span>
            <span className="shop-label">{shop.bought}</span>
          </p>
          <p>
            <span className="shop-figure">{shop.grams}</span>
            <span className="shop-label">would be home with the family</span>
          </p>
        </div>
        {shop.caution !== null && <p className="shop-caution">{shop.caution}</p>}
        {shop.note !== null && <p>{shop.note}</p>}
        <p className="shop-links">
          <a href={shop.news.href} target="_blank" rel="noopener noreferrer">
            {shop.news.label}
          </a>
          <a href={shop.replay} target="_blank" rel="noopener noreferrer">
            {shop.replayed}
          </a>
        </p>
      </div>
    </div>
  );
}
