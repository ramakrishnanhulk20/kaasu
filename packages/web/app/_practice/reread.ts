const EVENT = "kaasu:read-the-price-again";

/** Tells whichever screen shows a gold price to read it again. The failure card cannot reach that screen's reading itself. */
export function askForNewReading(): void {
  window.dispatchEvent(new Event(EVENT));
}

/** Calls `listener` each time a failure card asks for a new reading. Returns the way to stop listening. */
export function whenAskedToReadAgain(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
