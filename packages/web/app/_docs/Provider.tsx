"use client";

import { RootProvider } from "fumadocs-ui/provider/next";
import type { ReactNode } from "react";
import { DocsSearch } from "./DocsSearch";

/** Does the key press belong to a text field? The slash must stay a slash there. */
function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** Opens search on "/" and on Ctrl K or Command K. */
function opensSearch(event: KeyboardEvent) {
  if (event.key === "/") return !event.ctrlKey && !event.metaKey && !event.altKey && !isTyping(event.target);
  return event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey);
}

const HOT_KEYS = [
  { display: "/", key: opensSearch },
  { display: "Ctrl K", key: opensSearch },
];

/** The docs run in light only, so the library's theme switching is off. */
export function DocsProvider({ children }: { children: ReactNode }) {
  return (
    <RootProvider theme={{ enabled: false }} search={{ SearchDialog: DocsSearch, hotKey: HOT_KEYS }}>
      {children}
    </RootProvider>
  );
}
