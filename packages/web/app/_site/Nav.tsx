import Link from "next/link";
import { Mark } from "./Mark";

const LINKS = [
  { name: "How it works", href: "/#how" },
  { name: "If the shop shuts", href: "/#shut" },
  { name: "Questions", href: "/#questions" },
];

export function Nav() {
  return (
    <nav className="nav" aria-label="Main">
      <Link href="/" className="nav-brand">
        <Mark />
        <span>Kaasu</span>
      </Link>
      <div className="nav-links">
        {LINKS.map(({ name, href }) => (
          <Link key={name} href={href} className="nav-link">
            {name}
          </Link>
        ))}
      </div>
      <Link href="/#top" className="nav-button">
        My necklace
      </Link>
    </nav>
  );
}
