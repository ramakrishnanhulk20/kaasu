# Kaasu

Save for gold every month without losing it when the jeweller shuts.

This is an early version on Stellar's test network. It is being built in the open, and this page says what works and what does not.

## The problem

In South India many families save for gold with their local jeweller: a fixed amount each month for up to 11 months, then they collect jewellery. The money goes to the shop. When the shop shuts, the savers are left asking for it back. In October 2017 Nathella, a jeweller in Chennai, closed owing [over Rs 75 crore](https://www.thenewsminute.com/article/chennai-jeweller-nathella-sampathu-chetty-admits-cheating-investors-says-it-owes-over-rs-75) to its savers.

## What Kaasu does

Each payment buys grams of gold at that day's price. The gold sits in a contract in the family's name. The jeweller can see it and cannot take it. The family can leave on any day with every gram it paid for, even if the shop, this website and its makers are gone.

A shop can also put bonus gold into a pool and promise part of it to each family. It cannot promise the same gold twice.

## Try it

You need [Node.js](https://nodejs.org) 22.18 or later. No wallet, no key, no account.

```bash
npm ci
npm run dev
```

Open http://localhost:3100/lab. You pay three months, the jeweller shuts and tries to take your gold, the network refuses, and the gold comes home. Every step is a real transaction with a link.

The same from the command line, on the live test network:

| Command | What you see |
|---|---|
| `npm run proof` | All four checks below at once, in about a minute |
| `npm run first-payment` | One payment, checked against the gold price the oracle published |
| `npm run crowd` | Eight families join, pay and go home at the same time |
| `npm run refusals` | Thefts and forbidden actions, each one refused, with links |
| `npm run replay` | Six real collapses, one example saver each. Every gram paid for comes home. About two minutes |
| `npm run check:deployment` | Nobody can create the test gold or the test dollars, us included |

Results of the last runs are in [`proof`](proof). Contract addresses are in [`deployments/testnet.json`](deployments/testnet.json).

## What works today

| | |
|---|---|
| Opening a plan, paying, leaving with all the gold | Works on the test network |
| A shop's bonus pool | Written and tested, not used by the demo page yet |
| Collecting jewellery at the counter, and the bonus when the shop is not there | Designed in [ARCHITECTURE.md](ARCHITECTURE.md), not built yet |
| The website | One plain demo page |

## Real or stand-in

| | |
|---|---|
| The gold price | Real, from the [Reflector](https://reflector.network) oracle on Stellar's test network. It stands still when the gold market is closed |
| The refusals and the transfers | Real transactions on Stellar's test network |
| The gold | Stand-in. A test token, one unit for one gram. No metal behind it |
| The dollars | Stand-in. A test token, 1,000 per new account |
| A month | 10 seconds in the demo |

## What it does not do

Kaasu does not stop investment frauds, does not check the purity of jewellery and cannot recover a lost key. A real gold token may let its issuer take back a balance. Indian deposit rules need a lawyer before anyone uses this with real money. The full list is in the [threat model](docs/security/threat-model.md).

## Working on the contracts

You need [Rust](https://rustup.rs) and [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0. The right compiler version installs itself.

```bash
cd packages/contracts
cargo test
stellar contract build
```

| Folder | |
|---|---|
| `packages/contracts` | Three contracts in Rust, and the tests they must pass |
| `packages/client` | The TypeScript client used by the page and the scripts |
| `packages/web` | The demo page |
| `scripts` | Deploy, checks and proofs |
| `replay` | The six real cases, with sources |

## Licence

[MIT](LICENSE)
