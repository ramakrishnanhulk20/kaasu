# Kaasu

**Save for gold every month without losing it when the jeweller shuts.**

<!-- links -->[Live site](https://kaasu-gold.vercel.app) · [Video, 88 seconds](https://youtu.be/x0zjt1PCshs) · [Docs](https://kaasu-gold.vercel.app/docs) · [Proof](https://kaasu-gold.vercel.app/proof) · [Threat model](docs/security/threat-model.md)<!-- /links -->

![Save for gold. Keep it if the shop shuts. A necklace of gold coins, two of its months already paid.](packages/web/app/opengraph-image.png)

## Try it in one minute

| Open | What you will see | You need |
|---|---|---|
| <!-- page: = The front page -->[The front page](https://kaasu-gold.vercel.app/)<!-- /page --> | Pay three months, watch the shop shut and try to take your gold, see the network refuse, take the gold home | Nothing. No wallet, no key |
| <!-- page:proof = The proof page -->[The proof page](https://kaasu-gold.vercel.app/proof)<!-- /page --> | <!-- refusals.count -->15<!-- /refusals.count --> attacks on our own contracts, all refused, and six real collapses run again | Nothing |
| <!-- page:necklace = A practice plan -->[A practice plan](https://kaasu-gold.vercel.app/necklace)<!-- /page --> | Both sides of a plan: the family pays, the shop answers the door, both agree at the counter | Nothing |
| `npm run proof` | The same claims checked from your own computer, on the live test network, in two to four minutes | Node.js 22.18 |

Kaasu runs on Stellar's test network. The plan contract is <!-- contract:plan -->[`CDAVW6NZ...`](https://stellar.expert/explorer/testnet/contract/CDAVW6NZXX72ILZHCZRI4PEPKBSKZ27I6J23XMAXJX73HNVPSKLANPIV)<!-- /contract:plan -->. A payment: <!-- tx:payment -->[100 dollars became 0.8630 grams](https://stellar.expert/explorer/testnet/tx/d14f0a50a8b4464076fba25b0071375e41404e4ae3ee8932504156600124c383)<!-- /tx:payment -->. A theft that was refused: <!-- tx:refusal -->[the shop tried to take the plan's gold](https://stellar.expert/explorer/testnet/tx/658d4239b1a082f333a92d499b47c3b59ab38aa44f6a6d25559e5d0003811e77)<!-- /tx:refusal -->.

## For judges

| Your question | Our answer | Where to check |
|---|---|---|
| **Working product, 30.** Does it build, run and do what your README says? | One command starts it. Every claim is a command that runs on the live test network. <!-- crowd -->48 of 48<!-- /crowd --> transactions of eight families at once went through | [How to run](#how-to-run), [`proof`](proof) |
| **Innovation, 25.** Is this new for Stellar, or a real twist on a known idea? | We found no other gold savings plan on Stellar. The twist is the bonus pool: a shop can only promise gold it has already put in, so anyone can see if a shop is sound before joining it | [The bonus pool](#the-bonus-pool), [`plan`](packages/contracts/plan/src/lib.rs) |
| **Market fit, 25.** Who is it for, and would they actually use it? | Families who save for gold with a local jeweller, and honest jewellers who lost their trust. Six real collapses, dated and sourced. Not shown yet: a real family or shop using it | [Six real collapses](#six-real-collapses), [`replay/cases.json`](replay/cases.json) |
| **Code quality, 20.** Would another developer trust it and build on it? | Four small contracts with no owner. <!-- tests.contracts -->192<!-- /tests.contracts --> contract tests, <!-- tests.client -->131<!-- /tests.client --> for the client, the scripts and the app. A threat model that says what is not defended | [Threat model](docs/security/threat-model.md), [Architecture](ARCHITECTURE.md) |

## The problem

In South India many families save for gold with their local jeweller: a fixed amount each month for up to 11 months, then they collect jewellery. The money goes to the shop. When the shop shuts, the savers are left asking for it back. In October 2017 Nathella, a jeweller in Chennai, closed owing [over Rs 75 crore](https://www.thenewsminute.com/article/chennai-jeweller-nathella-sampathu-chetty-admits-cheating-investors-says-it-owes-over-rs-75) to its savers.

## What Kaasu does

| | A plan at the shop today | A plan on Kaasu |
|---|---|---|
| Where the money goes | Into the shop's account | Into gold, in a contract, in the family's name |
| Who can touch it | The shop | The family alone, or the family and the shop together |
| If the shop shuts | The family waits in line with everybody else | The family takes every gram home |
| The shop's bonus | A promise | Gold the shop has already put in |
| Leaving early | The shop decides | On any day, with every gram paid for |

Each payment buys grams of gold at that day's price. At the end both confirm at the counter, and the gold goes to the shop in return for the jewellery. If nobody is at the shop, the family knocks. A shop that is open answers with one tap. A shop that stays silent for a quarter of a month loses the bonus, and the family goes home with its gold and the bonus.

The bonus is for paying every month within that month. A late month still buys its gold in full, and the bonus is gone.

### The bonus pool

A shop puts bonus gold into a pool. Each new family reserves its share. When the pool is empty, the contract lets nobody else sign up. A shop that lives off new customers' money cannot fill it, so the pool shows if the shop is sound. The front page reads a real pool on the test network.

### Six real collapses

A family on an 11-month gold plan would have kept every gram it paid for in all six: Nathella, Pranav, Goodwin, a jeweller in Mysuru, Star Mark in Bahrain, and Farepak in the United Kingdom. In two of them the shop also borrowed money from customers, and Kaasu does nothing for that.

The saver in each case is an example: equal payments up to the month the shop shut. No source describes a real saver on an 11-month plan. Every gram is about the gold, not its price: in the Farepak case the gold was worth about 5% less than was paid in. Farepak sold hampers, not gold. Dates, sources and prices are in [`replay/cases.json`](replay/cases.json), and `npm run replay` plays all six on the test network.

## How to run

You need [Node.js](https://nodejs.org) 22.18 or later. No wallet, no key, no account, no environment variables.

```bash
npm ci
npm run dev
```

Open http://localhost:3100. You pay three months, the jeweller shuts and tries to take your gold, the network refuses, and the gold comes home. Every step is a real transaction with a link.

If port 3100 is taken, use another one: `npm run dev --workspace @kaasu/web -- --port 3101`. The commands below say that `packages/web/.env.local` was not found. That is fine: it only ever holds our own price key, and yours asks the live site for the gold price instead.

| Command | What you see | Takes about |
|---|---|---|
| `npm run proof` | Five checks at once: who controls the tokens, one payment, the crowd, the refusals and collection day | 2 to 4 minutes |
| `npm run first-payment` | One payment, checked against the live gold price | 30 seconds |
| `npm run crowd` | Eight families at two shops join, pay and go home at the same time | 1 minute |
| `npm run refusals` | Thefts and forbidden actions, each one refused | 2 to 4 minutes |
| `npm run collection-day` | Five endings: both turn up, the shop stays silent, the shop answers, a month was missed, a month was paid late | 2 minutes |
| `npm run replay` | Six real collapses, one example saver each. Every gram paid for comes home | 2 minutes |
| `npm run check:deployment` | Who controls each token and contract, read from the network | Under 30 seconds |
| `npm run keep-alive` | Tops the contracts up to about half a year of life. Anyone can run it. Soon after another run there is little to add, so the number of days stays the same | Under 1 minute |

The last results are in [`proof`](proof), with links. Each run writes its own result there, so git will show those files as changed.

### The two-minute path

1. Open the front page and press the large coin three times. Each press is a payment.
2. Press "Let the shop try to take it". The network refuses. Open the link: the transaction is on Stellar's explorer, marked as failed.
3. Press "Take my gold home". The grams arrive, with a link.
4. Scroll to the vault and try to rob it yourself.
5. Open the proof page.

## Real or stand-in

| | |
|---|---|
| The gold price | Real, copied by our server from the [Reflector](https://reflector.network) oracle on Stellar's live network. The test network's own gold feed stopped on 28 December 2026 |
| The transfers and the thefts that were refused | Real transactions on Stellar's test network, with links. Other forbidden actions are stopped in the network's trial run, so they leave no transaction |
| The gold | Stand-in. A test token, one unit for one gram. No metal behind it |
| The dollars | Stand-in. A test token, 1,000 per new account |
| A month | 10 seconds on the front page, 30 seconds in the practice plan |
| Both sides of a plan | In the practice plan one visitor holds the family's key and the shop's |

## The contracts

<!-- contracts -->

| Contract | One job | Address on the test network |
|---|---|---|
| The plan | Holds every family's gold and every shop's bonus pool | [`CDAVW6NZXX72ILZHCZRI4PEPKBSKZ27I6J23XMAXJX73HNVPSKLANPIV`](https://stellar.expert/explorer/testnet/contract/CDAVW6NZXX72ILZHCZRI4PEPKBSKZ27I6J23XMAXJX73HNVPSKLANPIV) |
| The gold desk | Sells test gold for test dollars at the copied price | [`CAKXRLGUQ2KE42RDJUKHCV7VR6YZPKP5NUXU3C2KIZZA6J2BZWY54UVI`](https://stellar.expert/explorer/testnet/contract/CAKXRLGUQ2KE42RDJUKHCV7VR6YZPKP5NUXU3C2KIZZA6J2BZWY54UVI) |
| The gold price | Holds a copy of the live gold price | [`CDSHS7ZDHXSEYAACJ4E5JLA6GUI5NME3KE45NAHK2WPWEQ22HMOZTLS7`](https://stellar.expert/explorer/testnet/contract/CDSHS7ZDHXSEYAACJ4E5JLA6GUI5NME3KE45NAHK2WPWEQ22HMOZTLS7) |
| The faucet | Gives each new account 1,000 test dollars, once | [`CDXAZAOPA7CTEVQJLOADXA2ZVB57PGTW4LCOTNEOKCSY24QIAGO6DWK4`](https://stellar.expert/explorer/testnet/contract/CDXAZAOPA7CTEVQJLOADXA2ZVB57PGTW4LCOTNEOKCSY24QIAGO6DWK4) |
| The test dollar | A stand-in for dollars. Only the faucet can make more | [`CAC6KH7CY7WHPNFOAU6D4YROSZMSSEOZJ7H2E2Z4SKJDTZIRBXK6NLXN`](https://stellar.expert/explorer/testnet/contract/CAC6KH7CY7WHPNFOAU6D4YROSZMSSEOZJ7H2E2Z4SKJDTZIRBXK6NLXN) |
| The test gold | A stand-in for gold, one unit for one gram. Only the gold desk can make more | [`CDMRHNJOEFKRIGD3MJESVWZPLILDP2AKZZNESMTUCX3MATVZ3I7VQSQ6`](https://stellar.expert/explorer/testnet/contract/CDMRHNJOEFKRIGD3MJESVWZPLILDP2AKZZNESMTUCX3MATVZ3I7VQSQ6) |

<!-- /contracts -->

The plan contract, in short. Every function with its limits and errors is in [ARCHITECTURE.md](ARCHITECTURE.md).

| Function | Who signs | What it does |
|---|---|---|
| `join` | Family and shop | Opens a plan and reserves the bonus |
| `pay` | Family | Buys gold into the plan |
| `leave` | Family | Takes every gram home, on any day |
| `collect` | Family and shop | The gold goes to the shop, the jewellery to the family |
| `knock` | Family | "I am here to collect" |
| `answer` | Shop | "So am I" |
| `claim_missed` | Family | Nobody answered: gold and bonus go home |
| `fund_pool`, `withdraw_pool`, `release_bonus` | Shop | Its own bonus gold, never a family's |

There is no owner, no admin and no way to replace the code. One key of ours still works: it posts the gold price, within limits, and can do nothing else.

What the network charged in the last run: joining a plan <!-- fee.join -->0.3648015<!-- /fee.join --> XLM, which pays for half a year of storage, a payment <!-- fee.pay -->0.0016931<!-- /fee.pay --> XLM, leaving <!-- fee.leave -->0.0015666<!-- /fee.leave --> XLM. The run is [`proof/first-payment.json`](proof/first-payment.json).

## How it fits together

```mermaid
flowchart LR
  family([Family]) -->|signs| page[Web page]
  shop([Shop]) -->|signs| page
  page -->|calls and reads| plan
  subgraph network [Stellar test network]
    plan[plan] --> desk[gold_desk]
    desk --> price[gold_price]
    plan --> gold[(Test gold)]
    desk --> gold
    desk --> usd[(Test dollar)]
  end
  server[Price route] -->|posts, signed| price
  server -->|reads| oracle[Reflector on the live network]
```

What happens inside a payment, and the ways a plan can end, are drawn in [ARCHITECTURE.md](ARCHITECTURE.md).

| Folder | |
|---|---|
| `packages/contracts` | Four contracts in Rust, and the tests they must pass |
| `packages/client` | The TypeScript client used by the pages and the scripts |
| `packages/web` | The website, the app screens, the docs and the price route. Next.js, Three.js |
| `scripts` | Deploy, checks and proofs |
| `replay` | The six real cases, with sources |
| `proof` | What the last runs found |

## Security

Kaasu is self-audited. No outside firm has reviewed it, and no static scan of the contracts could be run. What was done instead:

- a [threat model](docs/security/threat-model.md) written before the contracts, with every rule tied to a test or a check
- <!-- tests.contracts -->192<!-- /tests.contracts --> contract tests, some with random sequences of calls. Bugs were planted on purpose, and each had to make a test fail
- <!-- refusals.count -->15<!-- /refusals.count --> attacks on the live contracts, all refused. Seven were sent and turned down by the network, each with a link. The other eight were stopped in the network's own trial run, before anything was sent

```bash
cd packages/contracts
cargo test
stellar contract build
```

This needs [Rust](https://rustup.rs) and [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0. The right compiler version installs itself.

<!-- run -->

### The last run

28 December 2026, 11:04 UTC.

```text
cargo test in packages/contracts: 192 passed, 0 failed, 0 ignored
npm run test:client: 131 passed, 0 failed, 0 skipped, 0 todo, 0 cancelled
```

- [`proof/collection-day.json`](proof/collection-day.json): the ways a plan can end at the counter. Passed, 28 December 2026, 08:29 UTC.
- [`proof/crowd.json`](proof/crowd.json): families joining, paying and going home at the same time. Passed, 28 December 2026, 08:27 UTC.
- [`proof/first-payment.json`](proof/first-payment.json): one payment, checked against the live gold price. Passed, 28 December 2026, 08:55 UTC.
- [`proof/refusals.json`](proof/refusals.json): thefts and forbidden actions, each one refused. Passed, 28 December 2026, 08:30 UTC.
- [`proof/replay.json`](proof/replay.json): real collapses played again. Passed, 28 December 2026, 07:49 UTC.

<!-- /run -->

## What it does not do

Kaasu does not stop investment frauds, does not check the purity of jewellery and cannot recover a lost key. A real gold token may let its issuer take back a balance. Indian deposit rules need a lawyer before anyone uses this with real money. A stolen price key could post a false gold price within limits, which changes what a payment buys and never touches saved gold. The full list is in the [threat model](docs/security/threat-model.md).

## Thanks

To Stellar for the contracts platform and the test network, to [Reflector](https://reflector.network) for the gold price, and to the reporters whose work on the six cases is linked in [`replay/cases.json`](replay/cases.json).

## Licence

[MIT](LICENSE)
