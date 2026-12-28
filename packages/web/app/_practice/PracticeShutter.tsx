"use client";

import { useState } from "react";

/**
 * The shop's rolling shutter, drawn over the stage when nobody answered the knock.
 * `idle` is where it waits above the stage, `down` is shut, and `up` is the roll
 * back once the story starts again. It never rolls up before it has been down,
 * so opening the screen shows nothing.
 */
export function PracticeShutter({ down }: { down: boolean }) {
  const [wasDown, setWasDown] = useState(false);
  if (down && !wasDown) setWasDown(true);
  const state = down ? "down" : wasDown ? "up" : "idle";
  return (
    <div className="pr-shutter" data-state={state} aria-hidden="true">
      <div className="pr-shutter-slats" />
      <div className="pr-shutter-shade" />
      <div className="pr-shutter-foot">
        <div className="pr-shutter-handle" />
      </div>
    </div>
  );
}
