"use client";

import { useLayoutEffect, useRef } from "react";
import { kolam } from "../_site/kolam";
import "./street.css";

const DRAWING = kolam(7);
const VIEW = DRAWING.reach * 2;
/** The shutter has finished rising this far into the pinned stretch. The rest of it holds still so the words can be read. */
const RISE_SHARE = 0.7;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** How far through the pinned stretch the page is, 0 to 1, and how long that stretch is in pixels. */
function measure(section: HTMLElement, pin: HTMLElement): { raw: number; room: number } {
  const room = section.offsetHeight - pin.offsetHeight;
  const sticksAt = Number.parseFloat(getComputedStyle(pin).top) || 0;
  const raw = room > 0 ? (sticksAt - section.getBoundingClientRect().top) / room : 0;
  return { raw: clamp01(raw), room };
}

/**
 * The last screen. A shutter painted with "The shop can shut." rises as the
 * page scrolls and uncovers "Your gold stays." The progress is one number
 * written to a CSS variable, so React never draws again while it moves. Without
 * scripts, or with reduced motion, nothing is pinned and the shutter is a still band at the top.
 */
export function Closing() {
  const section = useRef<HTMLElement>(null);
  const pin = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = section.current;
    const stick = pin.current;
    if (root === null || stick === null) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let stopWatching: (() => void) | null = null;

    const start = () => {
      root.dataset.pinned = "true";
      let frame = 0;
      let shown = -1;
      const draw = () => {
        frame = 0;
        const lift = easeInOut(clamp01(measure(root, stick).raw / RISE_SHARE));
        if (lift === shown) return;
        shown = lift;
        root.style.setProperty("--lift", lift.toFixed(4));
      };
      const ask = () => {
        if (frame === 0) frame = requestAnimationFrame(draw);
      };
      const follow = () => {
        window.addEventListener("scroll", ask, { passive: true });
        window.addEventListener("resize", ask);
      };
      const unfollow = () => {
        window.removeEventListener("scroll", ask);
        window.removeEventListener("resize", ask);
      };
      const watcher = new IntersectionObserver(
        ([entry]) => {
          unfollow();
          if (entry?.isIntersecting) follow();
          ask();
        },
        { rootMargin: "200px 0px" },
      );
      watcher.observe(root);
      ask();
      return () => {
        watcher.disconnect();
        unfollow();
        cancelAnimationFrame(frame);
        delete root.dataset.pinned;
        root.style.removeProperty("--lift");
      };
    };

    const sync = () => {
      stopWatching?.();
      stopWatching = calm.matches ? null : start();
    };
    sync();
    calm.addEventListener("change", sync);
    return () => {
      calm.removeEventListener("change", sync);
      stopWatching?.();
    };
  }, []);

  // A key press can land on the button while the shutter still covers it. Scroll on until it is uncovered.
  const uncover = () => {
    const root = section.current;
    const stick = pin.current;
    if (root === null || stick === null || root.dataset.pinned !== "true") return;
    const { raw, room } = measure(root, stick);
    if (raw < RISE_SHARE) window.scrollBy({ top: (RISE_SHARE - raw) * room + 1, behavior: "instant" });
  };

  return (
    <section ref={section} className="section closing" aria-labelledby="closing-title">
      <div ref={pin} className="wrap closing-pin">
        <div className="closing-stage">
          <svg
            className="closing-kolam"
            viewBox={`${-DRAWING.reach} ${-DRAWING.reach} ${VIEW} ${VIEW}`}
            aria-hidden="true"
            focusable="false"
          >
            <path className="closing-kolam-line" d={DRAWING.path} />
            {DRAWING.dots.map(([x, y]) => (
              <circle key={`${x},${y}`} className="closing-kolam-dot" cx={x} cy={y} r={0.045} />
            ))}
          </svg>
          <div className="closing-light" aria-hidden="true" />

          <div className="closing-shutter">
            <div className="closing-slats" aria-hidden="true" />
            <p className="closing-line closing-painted">The shop can shut.</p>
            <div className="closing-foot" aria-hidden="true">
              <div className="closing-handle" />
            </div>
          </div>

          <div className="closing-words">
            <h2 id="closing-title" className="closing-line">
              Your gold <span className="closing-gold">stays</span>.
            </h2>
            <div className="closing-after">
              <p className="closing-ask">Try it now with test money. It takes a minute.</p>
              <a className="btn btn-main" href="/#top" onFocus={uncover}>
                <span>Pay month 1</span>
                <svg className="arrow" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M4 10h11M11 5l5 5-5 5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
