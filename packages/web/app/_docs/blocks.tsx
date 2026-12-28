import type { ReactNode } from "react";
import { Mermaid } from "./Mermaid";
import { contractNames, deployment, errorCode, errors, fact } from "./facts";
import type { ContractName } from "./facts";
import { repoJson, repoText } from "./repo";

const explorer = "https://stellar.expert/explorer/testnet";

function external(href: string, children: ReactNode) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** A contract or an issuing account, read from deployments/testnet.json when the page is built. */
export function Address({ name }: { name: string }) {
  const record = deployment();
  const issuer = /^issuer\.(usd|gold)$/.exec(name);
  const value = issuer?.[1] ? record.assets[issuer[1]]?.issuer : record.contracts[name];
  if (!value) throw new Error(`Address "${name}" is not in deployments/testnet.json.`);
  const kind = issuer ? "account" : "contract";
  return (
    <span className="dx-address">
      <code>{value}</code> {external(`${explorer}/${kind}/${value}`, "Open on Stellar Expert")}
    </span>
  );
}

/** The fingerprint of a contract's compiled code, from the same file. */
export function Wasm({ name }: { name: string }) {
  const value = deployment().wasm[name];
  if (!value) throw new Error(`Code fingerprint "${name}" is not in deployments/testnet.json.`);
  return <code className="dx-hash">{value}</code>;
}

/** The link to one deployment transaction. */
export function Tx({ name }: { name: string }) {
  const hash = deployment().transactions[name];
  if (!hash) throw new Error(`Transaction "${name}" is not in deployments/testnet.json.`);
  return external(`${explorer}/tx/${hash}`, name);
}

export function Fact({ name }: { name: string }) {
  return <>{fact(name)}</>;
}

/** An error as it appears on the network: its number and its name. Fails the build when the name is not in the source. */
export function Err({ contract, name }: { contract: ContractName; name: string }) {
  return (
    <code>
      #{errorCode(contract, name)} {name}
    </code>
  );
}

export function ErrorTable({ contract }: { contract: ContractName }) {
  if (!contractNames.includes(contract)) throw new Error(`Unknown contract "${contract}".`);
  return (
    <table>
      <thead>
        <tr>
          <th>Number</th>
          <th>Name</th>
          <th>Meaning</th>
        </tr>
      </thead>
      <tbody>
        {errors(contract).map((entry) => (
          <tr key={entry.code}>
            <td>{entry.code}</td>
            <td>
              <code>{entry.name}</code>
            </td>
            <td>{entry.says}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Turns `code` and [text](link) inside one table cell into elements. Nothing else in the README tables needs more. */
function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    if (match[1]) parts.push(<code key={match.index}>{match[1]}</code>);
    else if (match[2] && match[3]) parts.push(<span key={match.index}>{external(match[3], match[2])}</span>);
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function MarkdownTable({ text, where }: { text: string; where: string }) {
  const rows = text
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) => line.replace(/^\||\|\s*$/g, "").split("|").map((cell) => cell.trim()));
  const [head, , ...body] = rows;
  if (!head || body.length === 0) throw new Error(`${where} has no table.`);
  const named = head.some((cell) => cell !== "");
  return (
    <table>
      {named ? (
        <thead>
          <tr>
            {head.map((cell, index) => (
              <th key={index}>{inline(cell)}</th>
            ))}
          </tr>
        </thead>
      ) : null}
      <tbody>
        {body.map((row, index) => (
          <tr key={index}>
            {row.map((cell, column) => (
              <td key={column}>{inline(cell)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The first table under a heading of README.md, so the page and the README can never say two things. */
export function FromReadme({ heading }: { heading: string }) {
  const readme = repoText("README.md");
  const start = readme.indexOf(`## ${heading}\n`);
  if (start < 0) throw new Error(`README.md has no "${heading}" section.`);
  return <MarkdownTable text={readme.slice(start).split(/\n## /)[0] ?? ""} where={`README.md "${heading}"`} />;
}

/** The opening paragraph and the table of ARCHITECTURE.md. */
export function ArchitectureIntro() {
  const top = repoText("ARCHITECTURE.md").split("```mermaid")[0] ?? "";
  const paragraph = top.split("\n").find((line) => line !== "" && !line.startsWith("#") && !line.startsWith("|"));
  if (!paragraph) throw new Error("ARCHITECTURE.md has no opening paragraph.");
  return (
    <>
      <p>{inline(paragraph)}</p>
      <MarkdownTable text={top} where="ARCHITECTURE.md" />
    </>
  );
}

/** One of the three diagrams of ARCHITECTURE.md, counted from 1, drawn as written there. */
export function Diagram({ n, title }: { n: number; title: string }) {
  const charts = [...repoText("ARCHITECTURE.md").matchAll(/```mermaid\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");
  const chart = charts[n - 1];
  if (!chart) throw new Error(`ARCHITECTURE.md has no diagram number ${n}.`);
  // The first diagram is written left to right and would be about 1400 px wide. Drawn top to bottom it has the same boxes and arrows and fits a page column.
  return <Mermaid chart={chart.trim().replace(/^flowchart LR/, "flowchart TB")} title={title} />;
}


type Refusal = { attempt: string; refused: boolean; why: string; link?: string };

function codeName(code: number): string {
  const contract: ContractName = code < 200 ? "desk" : code < 300 ? "faucet" : code < 400 ? "plan" : "price";
  const found = errors(contract).find((entry) => entry.code === code);
  return found ? `#${code} ${found.name}` : `#${code}`;
}

/** Every attack of the last `npm run refusals` run, read from proof/refusals.json, with the reason the network gave. */
export function RefusalList() {
  const run = repoJson<{ results: Refusal[]; ranAt: string }>("proof/refusals.json");
  return (
    <table>
      <thead>
        <tr>
          <th>The attempt</th>
          <th>Refused</th>
          <th>Why</th>
        </tr>
      </thead>
      <tbody>
        {run.results.map((row) => {
          const code = /^contract error (\d+)$/.exec(row.why)?.[1];
          return (
            <tr key={row.attempt}>
              <td>{row.attempt}</td>
              <td>{row.refused ? "Yes" : "No"}</td>
              <td>
                {code ? <code>{codeName(Number(code))}</code> : "The network asked for a signature the attacker did not have"}
                {row.link ? <> {external(row.link, "See it on the network")}</> : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** One value from a proof file, for example the dollars paid in the last first-payment run. */
export function Proof({ file, path }: { file: string; path: string }) {
  let value: unknown = repoJson<unknown>(`proof/${file}.json`);
  for (const key of path.split(".")) {
    value = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    throw new Error(`proof/${file}.json has no value at "${path}".`);
  }
  return <>{String(value)}</>;
}

const WHAT = {
  plan: "Holds each family's gold and each shop's bonus pool",
  goldDesk: "The stand-in gold seller",
  faucet: "Gives a new account test dollars, once",
  goldPrice: "Holds a copy of the live gold price. One key may post, within bounds",
  usd: "The test dollar",
  gold: "The test gold",
  oracle: "The gold price feed the desk reads",
} as Record<string, string>;

/** Every contract of the deployment record with its address and, when it has one of ours, the fingerprint of its code. */
export function ContractList() {
  const record = deployment();
  return (
    <ul>
      {Object.entries(record.contracts).map(([name, address]) => (
        <li key={name}>
          <strong>{name}</strong>: {WHAT[name] ?? "Part of the deployment"}. <Address name={name} />
          {record.wasm[name] ? (
            <>
              <br />
              Code fingerprint: <Wasm name={name} />
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The live feed our price is copied from. The record names it from the day the price is copied. */
export function PriceSource() {
  const source = (deployment() as { priceSource?: { network: string; contract: string; keeper: string } }).priceSource;
  if (!source) return null;
  return (
    <ul>
      <li>
        Reflector on the {source.network} network: <code>{source.contract}</code> {external(`https://stellar.expert/explorer/public/contract/${source.contract}`, "Open on Stellar Expert")}
      </li>
      <li>
        The one key that may post the price: <code>{source.keeper}</code> {external(`${explorer}/account/${source.keeper}`, "Open on Stellar Expert")}
      </li>
    </ul>
  );
}

/** Every transaction of the deployment, in the order the record lists them, each linked to the network. */
export function Transactions() {
  return (
    <ul>
      {Object.entries(deployment().transactions).map(([name, hash]) => (
        <li key={name}>{external(`${explorer}/tx/${hash}`, name)}</li>
      ))}
    </ul>
  );
}
