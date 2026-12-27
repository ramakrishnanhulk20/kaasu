"use client";

import { useState } from "react";

/**
 * The rolling metal shutter of the shop. `idle` is where it waits above the
 * stage, `down` is shut, and `up` is the roll back once the story starts again.
 * It never plays the roll up before it has been down, so opening the page shows nothing.
 */
export function Shutter({ down }: { down: boolean }) {
  const [wasDown, setWasDown] = useState(false);
  if (down && !wasDown) setWasDown(true);
  const state = down ? "down" : wasDown ? "up" : "idle";
  return (
    <div className="shutter" data-state={state} aria-hidden="true">
      <div className="shutter-slats" />
      <div className="shutter-shade" />
      <div className="shutter-foot">
        <div className="shutter-handle" />
      </div>
    </div>
  );
}
