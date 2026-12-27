import { Mark } from "./Mark";

const LINKS = ["How it works", "If the shop shuts", "Questions"];

export function Nav() {
  return (
    <nav className="nav" aria-label="Main">
      <a href="#next" className="nav-brand">
        <Mark />
        <span>Kaasu</span>
      </a>
      <div className="nav-links">
        {LINKS.map((name) => (
          <a key={name} href="#next" className="nav-link">
            {name}
          </a>
        ))}
      </div>
      <a href="#next" className="nav-button">
        My necklace
      </a>
    </nav>
  );
}
