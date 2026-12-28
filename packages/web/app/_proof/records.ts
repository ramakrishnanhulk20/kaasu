import collection from "../../../../proof/collection-day.json" with { type: "json" };
import crowd from "../../../../proof/crowd.json" with { type: "json" };
import firstPayment from "../../../../proof/first-payment.json" with { type: "json" };
import refusalFile from "../../../../proof/refusals.json" with { type: "json" };
import replay from "../../../../proof/replay.json" with { type: "json" };
import cases from "../../../../replay/cases.json" with { type: "json" };
import testnet from "../../../../deployments/testnet.json" with { type: "json" };
import { dollars, grams4 } from "../_chain/figures";

/**
 * Everything the proof page shows is read here, from the saved files, while the page is built.
 * Each reader throws when a file says something failed, when a count is not the one the page
 * words say, or when a link goes anywhere but the test network or a source of the cases, so a
 * bad run can never reach a visitor looking like a good one.
 */

const EXPLORER_HOST = "stellar.expert";
const EXPLORER_PATH = "/explorer/testnet/";
const LIVE_EXPLORER_PATH = "/explorer/public/contract/";
const ADDRESS = /^C[A-Z2-7]{55}$/;
const UNIT = 10_000_000n;

const SOURCE_LINKS = new Set<string>([
  cases.sources.gold.link,
  ...cases.sources.rates.links,
  ...cases.cases.flatMap((one) => one.links),
]);

/** The one page on the public explorer that a link may go to: the live feed our gold price is copied from. */
function liveFeedPage(): string {
  const { network, contract } = testnet.priceSource;
  if (network !== "live" || !ADDRESS.test(contract)) {
    throw new Error("deployments/testnet.json does not name the live feed's contract in priceSource");
  }
  return `https://${EXPLORER_HOST}${LIVE_EXPLORER_PATH}${contract}`;
}

function explorerLink(url: string, where: string): string {
  if (url === liveFeedPage()) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${where} has a link that is not a web address: ${url}`);
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== EXPLORER_HOST || !parsed.pathname.startsWith(EXPLORER_PATH)) {
    throw new Error(`${where} has a link outside https://${EXPLORER_HOST}${EXPLORER_PATH}: ${url}`);
  }
  return url;
}

function sourceLink(url: string, where: string): string {
  if (!SOURCE_LINKS.has(url)) throw new Error(`${where} has a link that is not a source of the cases: ${url}`);
  return url;
}

/** Who published each source, by the end of its address. The archived pages are all TradeArabia. */
const PUBLISHERS: Record<string, string> = {
  "thequint.com": "The Quint",
  "thenewsminute.com": "The News Minute",
  "krishjayaprakash.blogspot.com": "Blog copy of a Times News Network report",
  "dtnext.in": "DT Next",
  "taxscan.in": "Taxscan",
  "oquilia.com": "Oquilia",
  "businesstoday.in": "Business Today",
  "thelogicalindian.com": "The Logical Indian",
  "thefederal.com": "The Federal",
  "gulfnews.com": "Gulf News",
  "ibbi.gov.in": "Tribunal order",
  "newskarnataka.com": "News Karnataka",
  "siasat.com": "Siasat",
  "web.archive.org": "TradeArabia",
  "judiciary.uk": "The judge's statement",
  "moneyweek.com": "MoneyWeek",
  "crimeandjustice.org.uk": "Centre for Crime and Justice Studies",
  "channel4.com": "Channel 4 News",
  "wsws.org": "World Socialist Web Site",
};

export type Source = { link: string; label: string };

/** Names each source after its publisher. A publisher with more than one page here gets them numbered. */
function namedSources(links: string[], where: string): Source[] {
  const names = links.map((link) => {
    const host = new URL(sourceLink(link, where)).hostname.replace(/^www\./, "");
    const name = PUBLISHERS[host];
    if (name === undefined) throw new Error(`${where} has a source at ${host}, which has no publisher's name`);
    return name;
  });
  return links.map((link, index) => {
    const name = names[index] ?? "";
    const many = names.filter((other) => other === name).length > 1;
    return { link, label: many ? `${name} ${names.slice(0, index + 1).filter((other) => other === name).length}` : name };
  });
}

/** A decimal written in grams, such as "2.242168", as whole 7-decimal units. */
function unitsOf(text: string, where: string): bigint {
  const found = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text);
  if (found === null) throw new Error(`${where} has a weight that is not a plain decimal: ${text}`);
  return BigInt(found[1] ?? "0") * UNIT + BigInt((found[2] ?? "").padEnd(7, "0"));
}

function cutGrams(text: string, where: string): string {
  return `${grams4(unitsOf(text, where))} grams`;
}

const NUMBER_WORDS: Record<number, string> = { 5: "Five", 6: "Six", 15: "Fifteen" };

/** The count written as a word. A count nobody has written the page for stops the build. */
export function numberWord(count: number, expected: number, where: string): string {
  const word = NUMBER_WORDS[count];
  if (count !== expected || word === undefined) {
    throw new Error(`${where} has ${count} entries, but the page is written for ${expected}`);
  }
  return word;
}

function mustHavePassed(file: { passed: boolean }, name: string): void {
  if (file.passed !== true) throw new Error(`proof/${name}.json says the run did not pass`);
}

/** The newest run among the proof files, as a date in UTC: "27 December 2026". */
export function lastRun(): string {
  const times = [refusalFile.ranAt, collection.ranAt, crowd.ranAt, replay.ranAt].map((text) => Date.parse(text));
  if (times.some((time) => Number.isNaN(time))) throw new Error("A proof file has a run time that is not a date");
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    Math.max(...times),
  );
}

/* ---------- Refusals ---------- */

const REASONS: Record<string, string> = {
  "The shop sends the plan's gold to itself": "The gold belongs to the plan contract, and it did not sign.",
  "The shop spends the family's dollars through its plan": "Only the family can sign for its dollars.",
  "The shop sends the family's dollars to itself": "Only the family can sign for its dollars.",
  "The shop closes the family's plan": "Only the family can close its plan alone.",
  "The shop creates gold for itself": "Only the gold desk can make test gold, and only for dollars paid in.",
  "The shop takes over the gold token": "The token answers to the desk contract. Nobody holds a key to it.",
  "The shop pays under its own name with the family's plan number": "There is no such plan under the shop's name.",
  "A family opens a plan with itself": "The family and the shop must be two accounts.",
  "A shop promises a bonus it has no gold for": "The pool did not hold that much gold.",
  "A family pays two months on the same day": "The second month had not started.",
  "A family asks for more gold than its dollars buy": "The price decides, not the buyer.",
  "A family's payment arrives twice": "That month was already paid.",
  "A family claims test dollars twice": "One gift for each account.",
  "A family takes its gold home twice": "The plan was already closed and empty.",
  "The shop posts its own gold price": "Only our price key can post one, and it did not sign.",
};

/** The first seven were sent and turned down by the network, so each has a transaction. The other eight stop before anything is sent. */
const SENT_REFUSALS = 7;

export type Slip = { number: number; attempt: string; reason: string; link: string | null };

export function refusals(): { word: string; slips: Slip[] } {
  mustHavePassed(refusalFile, "refusals");
  if (refusalFile.untouched !== true) throw new Error("proof/refusals.json says something was changed by an attack");
  const word = numberWord(refusalFile.results.length, 15, "proof/refusals.json");
  const slips = refusalFile.results.map((result, index): Slip => {
    if (result.refused !== true) throw new Error(`The attempt "${result.attempt}" was not refused`);
    const reason = REASONS[result.attempt];
    if (reason === undefined) throw new Error(`The attempt "${result.attempt}" has no reason in _proof/records.ts`);
    const link = "link" in result && typeof result.link === "string" ? explorerLink(result.link, result.attempt) : null;
    if ((index < SENT_REFUSALS) !== (link !== null)) {
      throw new Error(`The attempt "${result.attempt}" should ${index < SENT_REFUSALS ? "" : "not "}have a transaction`);
    }
    return { number: index + 1, attempt: result.attempt, reason, link };
  });
  return { word, slips };
}

/* ---------- Endings ---------- */

/** What the plan contract says each error means, taken from its own list of errors. Unknown codes stop the build. */
const ERROR_MEANINGS: Record<string, string> = {
  "302": "the plan was closed",
  "313": "the grams named were not the plan's payout",
  "315": "not every month was paid",
  "316": "no bonus was reserved",
  "318": "no knock was open",
  "320": "the window had not opened yet",
};

const SAYINGS: Record<string, string> = {
  "not signed by the family": "Refused: not signed by the family",
  closed: "Closed",
  "in time": "In time",
  "0 reserved": "Nothing reserved",
};

function plainFound(found: string, where: string): string {
  const code = /^contract error (\d+)$/.exec(found);
  if (code !== null) {
    const meaning = ERROR_MEANINGS[code[1] ?? ""];
    if (meaning === undefined) throw new Error(`${where} found "${found}", which _proof/records.ts has no words for`);
    return `Refused: ${meaning}`;
  }
  const weight = /^(\d+(?:\.\d+)?) grams$/.exec(found);
  if (weight !== null) return cutGrams(weight[1] ?? "", where);
  const seconds = /^(\d+) seconds to answer$/.exec(found);
  if (seconds !== null) return `${seconds[1]} seconds to answer`;
  const saying = SAYINGS[found];
  if (saying === undefined) throw new Error(`${where} found "${found}", which _proof/records.ts has no words for`);
  return saying;
}

export type Fact = { text: string; found: string; link: string | null };
export type Ending = { title: string; facts: Fact[] };

export function endings(): { word: string; days: Ending[] } {
  mustHavePassed(collection, "collection-day");
  const word = numberWord(collection.days.length, 5, "proof/collection-day.json");
  const days = collection.days.map((day): Ending => {
    const facts = day.facts.map((fact): Fact => {
      const where = `${day.title}: ${fact.fact}`;
      if (fact.ok !== true) throw new Error(`${where} did not hold`);
      return {
        text: fact.fact,
        found: plainFound(fact.found, where),
        link: "link" in fact && typeof fact.link === "string" ? explorerLink(fact.link, where) : null,
      };
    });
    return { title: day.title, facts };
  });
  return { word, days };
}

/* ---------- Six cases ---------- */

export type CaseRow = {
  id: string;
  name: string;
  place: string;
  shut: string;
  paidFor: string;
  home: string;
  withShop: string;
  refusal: string;
  homeLink: string;
  whatHappened: string;
  saversGot: string;
  /** What the same payments would have bought at the prices of the time, as on the landing page. */
  gramsThen: string;
  sources: Source[];
};

export function caseRows(): { word: string; rows: CaseRow[] } {
  mustHavePassed(replay, "replay");
  if (replay.kept !== replay.of) throw new Error(`proof/replay.json kept ${replay.kept} of ${replay.of}`);
  const word = numberWord(replay.of, 6, "proof/replay.json");
  if (cases.cases.length !== replay.of) throw new Error("replay/cases.json and proof/replay.json have different numbers of cases");
  const rows = cases.cases.map((one): CaseRow => {
    const result = replay.results.find((found) => found.id === one.id);
    if (result === undefined || result.failed !== null) throw new Error(`The case ${one.id} has no good result in proof/replay.json`);
    const { live } = result;
    const paidFor = unitsOf(live.gramsPaidFor, one.id);
    if (unitsOf(live.gramsHome, one.id) !== paidFor) throw new Error(`The case ${one.id} did not bring every gram home`);
    if (unitsOf(live.gramsWithShop, one.id) !== 0n) throw new Error(`The case ${one.id} left gold with the shop`);
    return {
      id: one.id,
      name: one.name,
      place: one.place,
      shut: one.shut,
      paidFor: cutGrams(live.gramsPaidFor, one.id),
      home: cutGrams(live.gramsHome, one.id),
      // The check above has already stopped anything but nothing at all.
      withShop: "0 grams",
      refusal: explorerLink(live.refusal, `${one.id} refusal`),
      homeLink: explorerLink(live.home, `${one.id} gold home`),
      whatHappened: one.whatHappened,
      saversGot: one.saversGot,
      gramsThen: `${grams4(BigInt(Math.floor(result.atThePricesOfTheTime.grams * 1e7)))} grams`,
      sources: namedSources(one.links, one.id),
    };
  });
  return { word, rows };
}

/** The two cases where money was also taken as a deposit, each with the sentence the case file carries. */
export function cautions(): { name: string; sentence: string }[] {
  const found = cases.cases.flatMap((one) => (one.kaasuDoesNotHelp === null ? [] : [{ name: one.name, sentence: one.kaasuDoesNotHelp }]));
  if (found.length !== 2) throw new Error(`replay/cases.json has ${found.length} cases Kaasu does not help with, but the page is written for 2`);
  return found;
}

/** How much less the gold was worth than the saver paid in, as a whole percent. Worked out from the file. */
export function farepakShortfall(): number {
  const result = replay.results.find((found) => found.id === "farepak-2006");
  if (result === undefined) throw new Error("The Farepak replay is missing from proof/replay.json");
  const { paid, worthWhenItShut } = result.atThePricesOfTheTime;
  const percent = Math.round((1 - worthWhenItShut / paid) * 100);
  if (percent < 4 || percent > 6) throw new Error(`The Farepak shortfall is ${percent}%, but the page says about 5%`);
  return percent;
}

export function priceSources(): { gold: string; rates: string } {
  const rates = cases.sources.rates.links[0];
  if (rates === undefined) throw new Error("replay/cases.json names no exchange rate source");
  return { gold: sourceLink(cases.sources.gold.link, "the gold price source"), rates: sourceLink(rates, "the exchange rate source") };
}

/* ---------- The crowd and the first payment ---------- */

export function crowdFigures(): { passed: number; wanted: number } {
  mustHavePassed(crowd, "crowd");
  if (crowd.transactionsPassed !== crowd.transactionsWanted) {
    throw new Error(`proof/crowd.json passed ${crowd.transactionsPassed} of ${crowd.transactionsWanted}`);
  }
  if (crowd.transactionsWanted !== 48 || crowd.steps.length !== 48) throw new Error("proof/crowd.json does not hold 48 transactions");
  if (crowd.families !== 8 || crowd.shops !== 2 || crowd.paymentsEach !== 3) {
    throw new Error("proof/crowd.json is not eight families, two shops and three payments each");
  }
  return { passed: crowd.transactionsPassed, wanted: crowd.transactionsWanted };
}

/** One payment, found by its step name in the list of transactions, with the figures that the same file checked. */
export function firstPaymentLine(): { link: string; sentence: string } {
  mustHavePassed(firstPayment, "first-payment");
  if (firstPayment.checks.some((check) => check.ok !== true)) throw new Error("proof/first-payment.json has a check that did not hold");
  const step = firstPayment.transactions.find((one) => one.step === "family pays month 1");
  if (step === undefined) throw new Error("proof/first-payment.json has no step called 'family pays month 1'");
  const link = explorerLink(step.link, "the first payment");
  if (!link.endsWith(step.hash)) throw new Error("The first payment's link does not end in its own hash");
  const grams = grams4(unitsOf(firstPayment.gramsCredited, "the first payment"));
  const price = dollars(BigInt(firstPayment.goldPrice.raw));
  return { link, sentence: `${firstPayment.dollarsPaid} dollars bought ${grams} grams at ${price} an ounce.` };
}

/* ---------- The contracts ---------- */

export type Address = { name: string; address: string; link: string };

function address(name: string, value: string): Address {
  if (!ADDRESS.test(value)) throw new Error(`The address for ${name} in deployments/testnet.json is not a contract address`);
  return { name, address: value, link: explorerLink(`https://${EXPLORER_HOST}${EXPLORER_PATH}contract/${value}`, name) };
}

/** The live network's own gold feed, which our server copies from. Its page is on the public explorer. */
function liveFeed(): Address {
  const { contract } = testnet.priceSource;
  const link = explorerLink(liveFeedPage(), "its source on the live network");
  return { name: "its source on the live network", address: contract, link };
}

export function contracts(): { main: Address[]; small: Address[] } {
  const { contracts: live } = testnet;
  for (const key of Object.keys(live) as (keyof typeof live)[]) {
    if (firstPayment.contracts[key] !== live[key]) throw new Error(`deployments/testnet.json and proof/first-payment.json name different contracts for ${key}`);
  }
  return {
    main: [address("the plan", live.plan), address("the gold desk", live.goldDesk), address("the faucet", live.faucet)],
    small: [
      address("the test dollar", live.usd),
      address("the test gold", live.gold),
      address("the copied gold price", live.goldPrice),
      liveFeed(),
    ],
  };
}
