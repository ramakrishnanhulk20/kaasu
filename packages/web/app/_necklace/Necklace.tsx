"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FlatNecklace } from "./FlatNecklace";
import type { Frame } from "./FlatNecklace";
import { COINS } from "./geometry";
import { COMPACT_BELOW } from "./look";
import { boundsInBox } from "./motion";
import type { NecklaceScene } from "./scene";
import type { NecklaceProps } from "./types";

/** flat: the drawing alone. fading: the canvas is coming in over it. live: 3D alone. failed: the drawing for good. */
type View = "flat" | "fading" | "live" | "failed";

const FADE_MS = 400;

export function Necklace(props: NecklaceProps) {
  const { stage, box, phase, paid, face, touch, places = COINS } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<NecklaceScene | null>(null);
  const latest = useRef(props);
  const [view, setView] = useState<View>("flat");
  const [frame, setFrame] = useState<Frame | null>(null);
  const [quick, setQuick] = useState(false);

  useLayoutEffect(() => {
    latest.current = props;
  });

  // The drawing is placed from the real positions of the stage and the box, read when they change.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const boxEl = box.current;
    if (!canvas || !boxEl) return;
    const read = () => {
      const c = canvas.getBoundingClientRect();
      const b = boxEl.getBoundingClientRect();
      if (b.width === 0) return;
      const next: Frame = {
        left: b.left - c.left,
        top: b.top + b.height / 2 - c.top - (b.width * 560) / 640 / 2,
        width: b.width,
        compact: b.width < COMPACT_BELOW,
        bounds: boundsInBox(c, b),
      };
      setFrame((old) => (old && sameFrame(old, next) ? old : next));
    };
    read();
    const watcher = new ResizeObserver(read);
    watcher.observe(canvas);
    watcher.observe(boxEl);
    if (stage.current) watcher.observe(stage.current);
    return () => watcher.disconnect();
  }, [stage, box]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let alive = true;
    let scene: NecklaceScene | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setView("flat");
    setQuick(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    import("./scene")
      .then(({ NecklaceScene: Scene }) => {
        if (!alive) return;
        scene = new Scene(canvas, stage, box, {
          onFirstFrame: () => {
            if (!alive) return;
            if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
              setView("live");
              return;
            }
            setView("fading");
            timer = setTimeout(() => alive && setView((now) => (now === "fading" ? "live" : now)), FADE_MS);
          },
          onLost: () => alive && setView("failed"),
        });
        sceneRef.current = scene;
        scene.update(latest.current);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        console.error("The 3D necklace could not start, so the flat drawing stays.", error);
        setView("failed");
      });
    return () => {
      alive = false;
      clearTimeout(timer);
      scene?.dispose();
      sceneRef.current = null;
    };
  }, [stage, box]);

  useEffect(() => {
    sceneRef.current?.update(latest.current);
  }, [phase, paid, places, face.month, face.grams, touch]);

  const drawn = view === "flat" || view === "fading" || view === "failed";
  return (
    <>
      {drawn && frame && <FlatNecklace frame={frame} story={{ phase, paid, face, places }} />}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          pointerEvents: "none",
          fontFamily: "var(--font-display)",
          fontWeight: "var(--display-weight)",
          opacity: view === "fading" || view === "live" ? 1 : 0,
          transition: quick ? "none" : `opacity ${FADE_MS}ms ease-out`,
        }}
      />
    </>
  );
}

function sameFrame(a: Frame, b: Frame) {
  return (
    Math.abs(a.left - b.left) < 0.01 &&
    Math.abs(a.top - b.top) < 0.01 &&
    Math.abs(a.width - b.width) < 0.01 &&
    a.compact === b.compact &&
    Math.abs(a.bounds.left - b.bounds.left) < 0.5 &&
    Math.abs(a.bounds.right - b.bounds.right) < 0.5 &&
    Math.abs(a.bounds.top - b.bounds.top) < 0.5
  );
}
