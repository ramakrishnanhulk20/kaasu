# Architecture

Four small contracts and a web page that talks to the network directly. No database, no owner key, no way to change the contracts after launch. One small server route copies the gold price from Stellar's live network, and its key can do nothing else.

| Contract | One job |
|---|---|
| `plan` | Holds each family's gold and each shop's bonus pool |
| `gold_desk` | Stand-in gold seller. Reads the gold price from `gold_price`, takes test dollars, creates test gold |
| `gold_price` | Holds a copy of the live gold price. One key may post, within bounds |
| `faucet` | Gives a new account 1,000 test dollars, once |

```mermaid
flowchart LR
  family([Family]) -->|signs| page[Web page]
  shop([Shop]) -->|signs| page
  page -->|calls and reads| rpc[Stellar RPC server]
  rpc --> plan
  subgraph network [Stellar test network]
    plan[plan]
    desk[gold_desk]
    faucet[faucet]
    price[gold_price]
    usd[(Test dollar)]
    gold[(Test gold)]
  end
  subgraph live [Stellar live network]
    oracle[Reflector gold price]
  end
  page -->|asks for a fresh price| server[Price route]
  server -->|reads| oracle
  server -->|posts, signed| price
  plan --> desk
  plan --> gold
  desk --> price
  desk --> usd
  desk --> gold
  faucet --> usd
```

The test dollar and the test gold are ordinary Stellar assets with no freeze and no seizure. One unit of gold is one gram. The desk is the only thing that can create gold and the faucet is the only thing that can create dollars. The accounts that issued them are locked.

## `plan`

`__constructor(gold: Address, desk: Address)`

```rust
pub struct Terms {
    pub monthly_usd: i128,  // above 0
    pub months: u32,        // 1 to 11
    pub period_secs: u64,   // 5 seconds to 30 days
    pub bonus_grams: i128,  // 0 up to what one account can hold
}

pub struct Plan {
    pub shop: Address,
    pub terms: Terms,
    pub start: u64,
    pub paid: u32,
    pub grams: i128,
    pub bonus: i128,              // still reserved
    pub knocked_at: u64,          // open knock, 0 for none
    pub answered_at: u64,         // latest answer, 0 for never
    pub open: bool,
}
```

A plan is found by its family and that family's own plan number, counted from 1. There is no number shared by everyone, so two families joining in the same second never reach for the same record.

A payment names its month. If it is sent twice, the second one is refused and never pays the month after. A plan never holds more, bonus included, than one Stellar account can receive.

Month k runs from `start + (k - 1) * period_secs` up to `start + k * period_secs`, the last second not included. `end` is `start + months * period_secs`.

**The bonus is for paying every month on time.** A month paid after it is over still buys gold, and the shop gets its bonus back in the same call. One late month is enough. `W`, the time a shop has to answer, is `max(period_secs / 4, 30)`. The collection window is `4 * W`, one month for any month of two minutes or longer.

| Function | Signed by | Allowed | Effect |
|---|---|---|---|
| `fund_pool(shop, grams)` | shop | always | shop's gold into its free pool |
| `withdraw_pool(shop, grams)` | shop | up to the free pool | free pool back to the shop |
| `join(family, shop, terms) -> u32` | family and shop | free pool covers the bonus | opens a plan, reserves the bonus |
| `pay(family, plan, month, min_grams) -> i128` | family | the next unpaid month, from `start + (month - 1) * period_secs`, before `end` | buys gold into the plan. A late month also gives the bonus back to the shop |
| `leave(family, plan) -> i128` | family | while open | all grams to the family, bonus to the free pool |
| `collect(family, plan, grams)` | family and shop | while open, `grams` matches exactly | grams to the shop, with the bonus when every month was paid on time |
| `knock(family, plan)` | family | every month paid on time, bonus reserved, no open knock, from `end`, before `end + 4W` | records the visit |
| `answer(family, plan)` | the plan's shop | before knock + W | clears the knock |
| `claim_missed(family, plan) -> i128` | family | from knock + W | grams and bonus to the family |
| `release_bonus(family, plan)` | the plan's shop | a month missed: from the second it is over. All paid: no open knock, from `end + 4W` and from the last answer + W | bonus to the free pool, the family's grams stay |

Reads: `get_plan(family, plan)`, `get_shop(shop)`, `plan_count(family)`, `totals()`, `config()`. `totals` puts the gold owed and pooled next to the gold really held.

## `gold_desk`

`__constructor(usd: Address, gold: Address, oracle: Address)`

- `quote(usd: i128) -> Quote { grams, price, timestamp }`
- `buy(payer: Address, usd: i128, min_grams: i128, to: Address) -> i128`
- `config() -> Config { usd, gold, oracle }`

Grams are `usd * 31.1034768 / price`, rounded down. The price is refused when it is missing, zero, from the future, older than 900 seconds, or not in 14 decimals.

## `gold_price`

`__constructor(keeper: Address, price: i128, timestamp: u64)`

- `post(price: i128, timestamp: u64)`, signed by the keeper
- `lastprice(asset) -> Option<PriceData { price, timestamp }>`, the same call as Reflector's, for gold only
- `decimals() -> u32`, always 14
- `keeper() -> Address`

A post is refused when the price is not above zero, when its time is in the future or more than 900 seconds back, when it is less than 240 seconds newer than the last one, when the last post is less than 240 seconds ago, or when it is more than 10 percent away from the last one and stamped less than a day after it. Nobody can change the keeper or the rules.

Why it exists: on 28 December 2026 Reflector's feed on the test network stopped giving a gold price, while the one on the live network went on. The route `/api/gold-price` reads the live one from three public servers, takes a price that two of them hold for the same moment, refuses when they disagree, and posts it here when somebody needs a price. With real money the desk would read Reflector directly.

## `faucet`

`__constructor(usd: Address)`

- `claim(to: Address)`

## What each payment does

`plan.pay` calls `gold_desk.buy`, which asks `gold_price` for the price, takes the dollars from the family and creates the grams in the plan contract. The plan contract then compares its own gold balance before and after. It credits that rise only when it equals what the desk reported. If any step fails, the dollars never leave the family.

```mermaid
sequenceDiagram
  actor Family
  participant Plan as plan
  participant Desk as gold_desk
  participant Oracle as gold_price
  participant Dollar as Test dollar
  participant Gold as Test gold
  Family->>Plan: pay(family, plan, month, min_grams), signed once
  Plan->>Plan: open, next month, due, before the end
  Plan->>Gold: how much do I hold?
  Plan->>Desk: buy(family, dollars, min_grams, plan)
  Desk->>Oracle: price of gold
  Oracle-->>Desk: price and time
  Desk->>Dollar: take the dollars from the family
  Desk->>Gold: create the grams in the plan contract
  Desk-->>Plan: grams sold
  Plan->>Gold: how much do I hold now?
  Plan->>Plan: credit the rise when it matches, return the bonus when late
  Plan-->>Family: grams credited
```

## The end of a plan

```mermaid
flowchart TD
  paid{Every month paid on time?}
  paid -->|no| short[The bonus is back with the shop]
  short --> home1[Family leaves with every gram, or both collect]
  paid -->|yes| come{Is the shop there?}
  come -->|yes| counter[Both sign: gold and bonus to the shop, jewellery to the family]
  come -->|no| knock[Family knocks]
  knock --> reply{Answer within W?}
  reply -->|yes| come
  reply -->|no| claim[Gold and bonus go home with the family]
```

On any day while the plan is open, the family can also just leave with every gram it paid for.
