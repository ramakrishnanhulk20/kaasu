import Link from "next/link";
import { deployment } from "../_chain/deployment";
import { Mark } from "./Mark";
import "./footer.css";

const PAGE_LINKS = [
  { name: "How it works", href: "/#how" },
  { name: "If the shop shuts", href: "/#shut" },
  { name: "Questions", href: "/#questions" },
  { name: "Proof", href: "/proof" },
];

const { contracts } = deployment;
const explorer = (address: string) => `https://stellar.expert/explorer/testnet/contract/${address}`;

const NETWORK_LINKS = [
  { name: "The plan contract", href: explorer(contracts.plan) },
  { name: "The gold desk", href: explorer(contracts.goldDesk) },
  { name: "The gold price feed", href: explorer(contracts.oracle) },
];

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap foot-inner">
        <div className="foot-about">
          <Link href="/" className="nav-brand">
            <Mark />
            <span>Kaasu</span>
          </Link>
          <p>
            Save for gold every month without losing it when the jeweller shuts. A test network build: nothing here is worth money.
          </p>
        </div>
        <div className="foot-cols">
          <nav aria-labelledby="foot-product">
            <h2 id="foot-product" className="foot-head">
              Product
            </h2>
            <ul className="foot-list">
              {PAGE_LINKS.map(({ name, href }) => (
                <li key={name}>
                  <Link href={href} className="foot-link">
                    {name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <nav aria-labelledby="foot-network">
            <h2 id="foot-network" className="foot-head">
              On the network
            </h2>
            <ul className="foot-list">
              {NETWORK_LINKS.map(({ name, href }) => (
                <li key={name}>
                  <a href={href} className="foot-link" target="_blank" rel="noopener noreferrer">
                    {name}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </div>
    </footer>
  );
}
