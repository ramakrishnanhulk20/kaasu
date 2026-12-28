import Link from "next/link";
import { Mark } from "./Mark";

export type Place = "home" | "proof" | "docs" | "necklace" | "counter" | "shop";

const HOME_LINKS = [
  { name: "How it works", href: "/#how" },
  { name: "If the shop shuts", href: "/#shut" },
  { name: "Proof", href: "/proof" },
  { name: "Questions", href: "/#questions" },
  { name: "Docs", href: "/docs" },
];

/** Always in the top row, on a phone and on the app screens too, because they are what a visitor in doubt looks for. */
const SHORT_LINKS: { name: string; href: string; place: Place }[] = [
  { name: "Proof", href: "/proof", place: "proof" },
  { name: "Docs", href: "/docs", place: "docs" },
];

const APP_LINKS: { name: string; href: string; place: Place }[] = [
  { name: "My necklace", href: "/necklace", place: "necklace" },
  { name: "The counter", href: "/counter", place: "counter" },
  { name: "The shop", href: "/shop", place: "shop" },
];

/** On the app screens the three screens take the middle, on a phone too, because people walk between them all the time. */
export function Nav({ place = "home" }: { place?: Place }) {
  const inApp = APP_LINKS.some((link) => link.place === place);
  return (
    <nav className="nav" data-app={inApp} aria-label="Main">
      <Link href="/" className="nav-brand">
        <Mark />
        <span>Kaasu</span>
      </Link>
      <div className="nav-links">
        {inApp
          ? APP_LINKS.map((link) => (
              <Link key={link.name} href={link.href} className="nav-link" aria-current={link.place === place ? "page" : undefined}>
                {link.name}
              </Link>
            ))
          : HOME_LINKS.map(({ name, href }) => (
              <Link key={name} href={href} className="nav-link" aria-current={href === `/${place}` ? "page" : undefined}>
                {name}
              </Link>
            ))}
      </div>
      <div className="nav-end">
        <div className="nav-short">
          {SHORT_LINKS.map((link) => (
            <Link key={link.name} href={link.href} className="nav-link" aria-current={link.place === place ? "page" : undefined}>
              {link.name}
            </Link>
          ))}
        </div>
        {inApp ? (
          <span className="nav-note">Test money only</span>
        ) : (
          <Link href="/necklace" className="nav-button">
            My necklace
          </Link>
        )}
      </div>
    </nav>
  );
}
