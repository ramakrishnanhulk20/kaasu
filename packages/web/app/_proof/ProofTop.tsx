import { lastRun } from "./records";
import "./proof.css";

const JUMPS = [
  { name: "Refusals", href: "#refusals" },
  { name: "Endings", href: "#endings" },
  { name: "Six cases", href: "#cases" },
  { name: "Contracts", href: "#contracts" },
  { name: "Limits", href: "#limits" },
];

export function ProofTop() {
  return (
    <header className="wrap proof-top">
      <h1 className="proof-title">
        <span className="proof-line">Do not believe us.</span>
        <span className="proof-line proof-gold">Check.</span>
      </h1>
      <p className="section-lead proof-top-lead">
        The big claims on this site were run on Stellar's test network. Here are the results, each with a link or a command. Last run:{" "}
        {lastRun()}.
      </p>
      <nav aria-label="On this page">
        <ul className="proof-jump">
          {JUMPS.map(({ name, href }) => (
            <li key={name}>
              <a href={href}>{name}</a>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}
