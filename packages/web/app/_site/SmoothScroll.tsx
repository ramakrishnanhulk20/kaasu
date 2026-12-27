"use client";

import Lenis from "lenis";
import "lenis/dist/lenis.css";
import { useEffect, useRef } from "react";

const CARRIED_KEY = "kaasu-carried-section";
const SETTLE_TRIES = 2;
const CLOSE_ENOUGH_PX = 4;
const LONGEST_STEP_MS = 50;
const LATE_CHECK_MS = 1500;

type Props = {
  /**
   * Next leaves its not-found page by a full page load, which would jump straight to a
   * section. With this on, a link to a section of the home page opens the home page at the
   * top and glides down from there.
   */
  carriesLinks?: boolean;
};

function takeCarried(): string | null {
  try {
    const hash = window.sessionStorage.getItem(CARRIED_KEY);
    window.sessionStorage.removeItem(CARRIED_KEY);
    return hash;
  } catch {
    return null;
  }
}

function plainLeftClick(event: MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function SmoothScroll({ carriesLinks = false }: Props) {
  const carried = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    // The ref keeps its answer when React runs this effect twice in development.
    if (carried.current === undefined) carried.current = takeCarried();

    const quiet = window.matchMedia("(prefers-reduced-motion: reduce)");
    let lenis: Lenis | null = null;
    let frame = 0;
    let arrival = 0;
    let lateCheck = 0;
    let userInputs = 0;

    // Read through a function so the type checker does not freeze the value at null.
    const running = () => lenis;

    // Sections above the target can change height while the glide runs, so the glide can end a little short. Aim again.
    const settle = (target: HTMLElement, triesLeft: number) => {
      const instance = running();
      if (!instance || triesLeft <= 0) return;
      const margin = Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
      if (Math.abs(target.getBoundingClientRect().top - margin) < CLOSE_ENOUGH_PX) return;
      instance.scrollTo(target, { onComplete: () => settle(target, triesLeft - 1) });
    };

    const glideTo = (target: HTMLElement) => {
      const instance = running();
      if (!instance) {
        target.scrollIntoView({ behavior: "instant" });
        return;
      }
      window.clearTimeout(lateCheck);
      instance.scrollTo(target, {
        onComplete: () => {
          settle(target, SETTLE_TRIES);
          // A live figure loading above the section can push it down after the glide has ended. Look once more, unless the visitor has taken over.
          const inputsThen = userInputs;
          lateCheck = window.setTimeout(() => {
            if (userInputs === inputsThen) settle(target, 1);
          }, LATE_CHECK_MS);
        },
      });
    };

    const start = () => {
      const instance = new Lenis({ lerp: 0.12 });
      lenis = instance;
      instance.on("virtual-scroll", () => {
        userInputs += 1;
      });
      // When a section above the glide changes height the browser nudges the scroll to keep the view still, and the
      // glide then pulls it back. Switched off while Lenis runs, the glide stays smooth and settle() finishes the job.
      document.documentElement.style.overflowAnchor = "none";
      // One long frame (the page waking up, a tab coming back) would otherwise swallow most of a glide in a single step.
      let lastFrame = 0;
      let clock = 0;
      const tick = (time: number) => {
        clock += Math.min(time - (lastFrame || time), LONGEST_STEP_MS);
        lastFrame = time;
        instance.raf(clock);
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      lenis?.destroy();
      lenis = null;
      document.documentElement.style.removeProperty("overflow-anchor");
    };

    const follow = () => {
      if (quiet.matches) stop();
      else if (lenis === null) start();
    };

    // Lenis has its own anchors option, but Next's Link jumps to the section first and the
    // glide then starts again from the old place, so the links are taken over here instead.
    const onLinkClick = (event: MouseEvent) => {
      if (!running() || !plainLeftClick(event) || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>("a[href]");
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const url = new URL(link.href);
      if (url.origin !== window.location.origin || url.pathname !== window.location.pathname || !url.hash) return;
      const target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      if (url.hash !== window.location.hash) window.history.pushState(null, "", url.hash);
      glideTo(target);
    };

    follow();
    quiet.addEventListener("change", follow);
    document.addEventListener("click", onLinkClick, true);

    if (carried.current) {
      const section = carried.current;
      arrival = requestAnimationFrame(() => {
        const target = document.getElementById(decodeURIComponent(section));
        if (!target) return;
        glideTo(target);
        window.history.replaceState(null, "", `#${section}`);
      });
    }

    return () => {
      cancelAnimationFrame(arrival);
      window.clearTimeout(lateCheck);
      quiet.removeEventListener("change", follow);
      document.removeEventListener("click", onLinkClick, true);
      stop();
    };
  }, []);

  useEffect(() => {
    if (!carriesLinks) return;
    const onClick = (event: MouseEvent) => {
      if (!plainLeftClick(event) || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>('a[href^="/#"]');
      if (!link) return;
      try {
        window.sessionStorage.setItem(CARRIED_KEY, new URL(link.href).hash.slice(1));
      } catch {
        // Without storage the link works as a plain link and the page opens at the section.
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      window.location.assign("/");
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [carriesLinks]);

  return null;
}
