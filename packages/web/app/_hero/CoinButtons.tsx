"use client";

import { useEffect, useRef, useState } from "react";
import type { Coin } from "./state";
import { grams7, pricePerOunce } from "../_chain/figures";
import { BIG_COIN, BOX, COIN_R, coinAt, slotOfMonth } from "../_necklace/geometry";
import type { NecklaceProps } from "../_necklace/types";

/** A place in the 640 by 560 box, as a share of the box, so it holds at any size. */
function around(x: number, y: number, radius: number) {
  return {
    left: `${((x - radius) / BOX.width) * 100}%`,
    top: `${((y - radius) / BOX.height) * 100}%`,
    width: `${((radius * 2) / BOX.width) * 100}%`,
    height: `${((radius * 2) / BOX.height) * 100}%`,
  };
}

type BigProps = {
  label: string;
  disabled: boolean;
  onPress: () => void;
  onTouch: (touch: NecklaceProps["touch"]) => void;
};

/** The large coin as a real button. It has no look of its own: the coin underneath is the picture. */
export function BigCoinButton({ label, disabled, onPress, onTouch }: BigProps) {
  return (
    <button
      type="button"
      className="big-coin"
      data-big-coin
      style={around(BIG_COIN.x, BIG_COIN.y, BIG_COIN.r)}
      aria-label={label}
      aria-disabled={disabled}
      onClick={disabled ? undefined : onPress}
      onPointerEnter={() => onTouch("hover")}
      onPointerLeave={() => onTouch("none")}
      onPointerDown={() => onTouch("press")}
      onPointerUp={(event) => onTouch(event.pointerType === "mouse" ? "hover" : "none")}
      onPointerCancel={() => onTouch("none")}
      onKeyDown={(event) => {
        if (event.key === " " || event.key === "Enter") onTouch("press");
      }}
      onKeyUp={() => onTouch("none")}
      onBlur={() => onTouch("none")}
    />
  );
}

/** One button over each coin on the chain. Its card opens on hover, focus or a tap, and closes on Escape or on leaving. */
export function GoldCoinButtons({ coins }: { coins: Coin[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const touched = useRef(false);

  useEffect(() => {
    if (open === null) return;
    const close = () => setOpen(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onDown = (event: PointerEvent) => {
      const inside = event.target instanceof Element && event.target.closest("[data-gold-coin]") !== null;
      if (!inside) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <>
      {coins.map((coin) => {
        const { x, y } = coinAt(slotOfMonth(coin.month));
        const shown = open === coin.month;
        const leave = () => setOpen((now) => (now === coin.month ? null : now));
        return (
          <div
            key={coin.month}
            className="gold-coin"
            data-gold-coin
            style={around(x, y, COIN_R)}
            onPointerEnter={(event) => event.pointerType === "mouse" && setOpen(coin.month)}
            onPointerLeave={(event) => event.pointerType === "mouse" && leave()}
            onFocus={() => setOpen(coin.month)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) leave();
            }}
          >
            <button
              type="button"
              className="gold-coin-button"
              aria-label={`Month ${coin.month}, ${grams7(coin.grams)} grams`}
              aria-expanded={shown}
              onPointerDown={(event) => {
                touched.current = event.pointerType !== "mouse";
              }}
              onClick={() => setOpen((now) => (touched.current && now === coin.month ? null : coin.month))}
            />
            {shown && (
              <div className="coin-card-anchor">
                <div className="coin-card">
                  <p className="coin-card-month">{`Month ${coin.month}`}</p>
                  <p>{`${grams7(coin.grams)} grams`}</p>
                  {coin.price !== null && <p>{`at ${pricePerOunce(coin.price)}`}</p>}
                  {coin.link !== null && (
                    <a href={coin.link} target="_blank" rel="noopener noreferrer">
                      See it on the network
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
