import { CopyButton } from "./CopyButton";
import { contracts } from "./records";
import type { Address } from "./records";

const WHAT = [
  { name: "The plan:", does: "holds every family's gold and every shop's bonus." },
  { name: "The gold desk:", does: "sells test gold at the public price." },
  { name: "The faucet:", does: "gives each new account 1,000 test dollars, once." },
];

const SMALL_NAMES = ["The test dollar", "The test gold", "The copied gold price", "Its source, on the live network"];

const COMMANDS = [
  { command: "npm ci", does: "Install" },
  { command: "npm run proof", does: "Payment, crowd, endings and refusals, two to five minutes" },
  { command: "npm run replay", does: "The six cases, about two minutes" },
  { command: "npm run check:deployment", does: "Nobody can make test gold or dollars by hand" },
];

function Where({ one }: { one: Address }) {
  return (
    <>
      <code className="proof-address">{one.address}</code>
      <div className="proof-contract-actions">
        <CopyButton text={one.address} what={`the address of ${one.name}`} />
        <a href={one.link} target="_blank" rel="noopener noreferrer" aria-label={`Open on the network: ${one.name}`}>
          Open on the network
        </a>
      </div>
    </>
  );
}

export function Contracts() {
  const { main, small } = contracts();
  if (main.length !== WHAT.length || small.length !== SMALL_NAMES.length) {
    throw new Error("The contract lines and their words do not match in number");
  }
  return (
    <section id="contracts" className="section wrap proof-section" aria-labelledby="contracts-title">
      <h2 id="contracts-title" className="section-title">
        The contracts.
      </h2>
      <div className="proof-chain">
        <div>
          <ul className="proof-contracts">
            {main.map((one, index) => (
              <li key={one.address} className="proof-contract">
                <p className="proof-contract-what">
                  <strong>{WHAT[index]?.name}</strong> {WHAT[index]?.does}
                </p>
                <Where one={one} />
              </li>
            ))}
          </ul>
          <ul className="proof-contracts proof-contracts-small">
            {small.map((one, index) => (
              <li key={one.address} className="proof-contract">
                <p className="proof-contract-what">
                  <strong>{SMALL_NAMES[index]}</strong>
                </p>
                <Where one={one} />
              </li>
            ))}
          </ul>
        </div>
        <aside className="proof-terminal" aria-labelledby="terminal-title">
          <h3 id="terminal-title" className="proof-terminal-title">
            Run it yourself
          </h3>
          <ul className="proof-cmds">
            {COMMANDS.map(({ command, does }) => (
              <li key={command} className="proof-cmd">
                <div className="proof-cmd-text">
                  <code className="proof-cmd-code">{command}</code>
                  <p>{does}</p>
                </div>
                <CopyButton text={command} what={`the command ${command}`} tone="stage" />
              </li>
            ))}
          </ul>
          <p className="proof-terminal-need">You need Node.js 22.18 or later. No wallet, no key, no account.</p>
        </aside>
      </div>
    </section>
  );
}
