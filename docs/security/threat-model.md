# Threat model

Written before the contracts, because they can never be changed after launch. Section C is the definition of done: the code is finished when every line in it has a passing test.

Kaasu is self-audited. No outside firm has reviewed it.

## A. What kind of system this is

Kaasu is a shared ledger that holds money for several parties at once. One contract keeps every family's savings and every shop's bonus pool in a single gold balance. It pays gold out when the right people have signed and the clock allows it. It buys gold at a price that our own server copies from an oracle on Stellar's live network. The web page acts as a wallet: it holds keys, reads values from the page address, and builds transactions from the answers of a public server.

What usually goes wrong with systems like this, and where it could happen here:

| Risk | Where it could happen in Kaasu |
|---|---|
| Acting on someone else's plan | Every write names a plan. If the signer is not checked against the plan's own record, one shop could release another shop's bonus into its own pool and withdraw it |
| Paying one person with another's gold | All gold sits in one balance, so a wrong figure at closing does not fail. It is quietly paid from other people's savings |
| Steps in the wrong order | A plan can be open, paid in full, knocked, answered, released or closed. A second close or a stale bonus figure pays twice or strands gold |
| Two deadlines on the same second | Every transaction in one ledger carries the same time. Where two rules meet, the order inside the ledger picks the winner |
| A price from outside | A missing, zero, old or differently scaled price would mint free gold |
| A key that is always online | The server that copies the gold price holds a key. Whoever steals it can post a false price |
| Outside code running during a payment | Stellar refuses calls back into a running contract, but the oracle and a contract account's own signature check still run inside `pay`. Gold they send in would be counted |
| Arithmetic | Negative amounts, overflow, and payments that round down to zero grams |
| Signing something else | A page that signs whatever a server returns, or one person playing both sides of a plan |
| Gold stuck for good | There is no owner to rescue anything. A transfer that cannot be delivered or a list that grows too long could lock a plan |
| Keys in a browser | Demo keys sit in browser storage. A script injected into the page could take them |

The one server route takes no input at all, so nobody can feed it anything. Not applicable: database, file and session attacks, because there is no database, file or session. Cross-site request forgery, because every action needs a signature, and asking the server for a fresh price is open to everybody on purpose.

## B. Who could attack, and with what

**Where untrusted data comes in**
1. Any account can call any public function.
2. A valid signature is trusted only for the exact call that was signed.
3. The desk trusts our price contract for a price, its scale and its time. That contract trusts one key of ours, within bounds. Our server trusts Reflector on the live network, as told by up to three public servers.
4. A family or shop can be a contract with its own signature rules, which is outside code.
5. The network sets the clock.
6. A public server gives the page its readings, its simulations and its fee suggestions.
7. The page address, a connected wallet and browser storage all feed the page.
8. The deploy key controls both test tokens until it is locked.

**What an attacker can choose:** addresses, plan numbers, amounts, plan terms, which second a call lands in, whether an account can receive gold, extra signers on an account, gold sent straight to the contract, everything in the page address, and lookalike contracts that send lookalike events.

**What is worth attacking:** the plan contract can send its whole gold balance. The desk is the only thing that can create test gold. The faucet is the only thing that can create test dollars. The page holds two keys per visitor. The price key can move the price at which test gold is sold, and nothing else.

**The five things an attacker would try first**
1. Take gold from someone else's plan.
2. Get grams that were never paid for.
3. Win or block the shop's bonus by timing.
4. Freeze a family's or a shop's gold for good.
5. Get someone to sign something other than what they see.

## C. What must always be true

W is the time a shop has to answer: a quarter of a month, and never less than 30 seconds. `end` is the start plus all the months.

### The plan contract

| | Must always be true | Stops |
|---|---|---|
| C1 | A change to a plan needs the signature of the family or shop written on that plan. It touches only that plan and that plan's shop | A stranger, or another shop, acting on someone's plan |
| C2 | The contract's real gold is at least what it owes families plus all shop pools. Each total equals the sum of its parts after every call | One party's mistake being paid with another's gold |
| C3 | A closed plan holds nothing and accepts nothing. Closing sends every gram to exactly one place | A plan closed twice, or a bonus left stranded |
| C4 | Payouts use the bonus still reserved, never the bonus first promised. The bonus goes along only when every month was paid within that month. A late month buys its gold in full and gives the bonus back to the shop in the same call | A bonus paid twice |
| C5 | A payment credits exactly the rise in the contract's gold. The rise equals what the desk reports, is above zero and is at least the family's minimum. Otherwise the whole payment is undone | Phantom gold, and months that bought nothing |
| C6 | No two opposing deadlines share a second. Each window includes its first second and excludes its last | Races inside one ledger |
| C7 | A shop always has at least 30 seconds to answer a knock, by the network's clock, however short the demo month | A knock nobody could answer in time |
| C8 | A plan cannot start with the family and the shop being the same address, or with terms outside the limits. Both sign the same full terms | Fake plans that inflate a shop's page, and terms one side never saw |
| C9 | Every amount moved is above zero and all arithmetic is checked | Negative credits, wrapped numbers, empty transfers that fail |
| C10 | Gold goes only to an address that signed that same call. The contract never lends its own authority to another contract | One side's broken account blocking the other side's way out |
| C11 | A family can leave an open plan on any day with every gram it paid for, whatever the shop has done. An earned claim never expires | A shop holding savings hostage |
| C12 | There is no owner, no admin and no way to replace the code. The only key of ours that still works is the one that posts the gold price (C25). It cannot be replaced, by us or by a thief | A hidden way in, including ours |
| C13 | No record that matters can be deleted by expiry. No call loops over a list that grows | A plan that vanishes, or a family that can no longer join |
| C14 | A live shop that answers in time never loses its bonus, and no family can hold that bonus back without end. A family that pays every month on time never loses it to anything the shop does | A family skipping the shop to keep the bonus |
| C22 | One family's call never fails because another family acted at the same moment. Which records a call touches is fixed by its own family and shop. Calls that move gold also update one shared total, so they may wait for each other and never fail for it | Families breaking each other's calls by accident. Somebody who pays to flood the network can still delay them: see below |
| C23 | A payment names its month, and a month is paid once | A payment sent twice, by a nervous thumb or a lost answer, paying two months |
| C24 | A plan never holds more, bonus included, than one account can receive | A broken gold price filling a plan that could then never be emptied |

### The gold desk and the faucet

| | Must always be true | Stops |
|---|---|---|
| C15 | The desk sells only at a price that exists, is above zero, has 14 decimals, is not from the future and is at most 900 seconds old. A quote and a sale use the same sum | Gold sold at no price, an old price or a price in another scale. It does not stop a false price: see C25 and below |
| C25 | The price contract takes a price only when its one keeper signed it, it is above zero, not from the future, at most 900 seconds old, at least 240 seconds newer than the last one, at least 240 seconds after the last post by the network's clock, and within 10 percent of the last one unless it is stamped more than a day later. Nobody can change the keeper or these rules. The keeper's signature is good for nothing else in Kaasu | A stranger setting the price, and a stolen key or a broken server jumping it to any figure at once |
| C16 | Gold is created only inside a sale. Test dollars are created only inside a faucet claim, once per address | Tokens from nowhere |
| C17 | Before the first plan opens, a public script shows that both token issuers are locked for good, with no other signers, no open offers and no special powers switched on, and that from birth to lock they took no step but setting up and handing over | Us creating or seizing tokens later, or having made some before |

### The page and the scripts

| | Must always be true | Stops |
|---|---|---|
| C26 | The server posts only a price that at least two of three public servers read from Reflector's contract on the live network, for the same moment. When two of them differ about any moment, it posts nothing. One server is believed alone only when no other answers. Its key never appears in an answer, a log or an error | One lying server setting our price, and a leaked key |
| C27 | The page shows the gold price, its age and where it comes from before the family pays | A family paying at a price it never saw |
| C18 | Nothing is signed unless it is exactly the call that was built, with exactly the inner calls that belong to it, for the test network, under a fee limit, and valid for about two minutes. A higher fee is named and needs a yes | A lying server, a changed oracle that asks for the family's other money, or a wallet pointed at the main network |
| C19 | One strict reader checks every value from the page address. Such a value never sets an amount, a term or a contract. Text from the network is only ever shown as text | Key theft, and links that change what gets signed |
| C20 | The screen shows only what the known contracts say. An archived record is shown as archived, never as zero | Lookalike contracts, and savings that seem to vanish |
| C21 | At the counter, the shop is told to hand over the jewellery only once the collection is final on the network | A family that takes the jewellery and then leaves with the gold |
| C28 | The page never overwrites or deletes stored keys that may hold money, and it can read back every entry it writes | Two open tabs, or a tab that slept, throwing away a visitor's keys |

### How the code is written

1. **One rule instead of a list.** Signature checks belong to the network. Party checks read the plan's own record. Neither can tell who controls an address.
2. **Compare like with like.** Oracle time and network time are both in seconds. A quote and a sale share one function. The page compares decoded addresses, not text.
3. **Treat outputs as inputs.** Events carry values read back after the change. A simulation is checked before it is signed.
4. **When unsure, refuse.** A missing price, a strange state, an overflow or a zero result undoes the call.
5. **Say what is not defended.** That is the next section.

## What Kaasu does not defend against

- **A lost key.** Nobody can recover the gold. Demo keys disappear when the browser's site data is cleared.
- **A dishonest counter.** A shop can answer every knock and still refuse to hand over jewellery. It then keeps its own bonus. The family keeps every gram it paid for.
- **The jewellery itself.** Purity, weight and making charges are outside the contract.
- **A server that lies about the time.** The other party's signature lives about two minutes, counted from the ledger number the server names. A lying server could stretch that. The signature is still good only for the one call both agreed to.
- **Being talked into signing.** A family that signs a collection before it has the jewellery gives the gold away.
- **One person behind two accounts.** The contract cannot tell, so a shop can open plans with its friends.
- **A false gold price within the bounds of C25.** Whoever holds the price key can move the price by up to 10 percent every four minutes, and by any amount after a day of silence. A stolen key cannot be called back: the way out is a new price contract, with a new desk and a new plan contract. A price that is too high gives families fewer grams for their dollars. One that is too low lets a shop fill its pool cheaply. The minimum in each payment does not help, because our page takes it from the same price: it only stops a change between looking and paying. Comparing the price with a gold rate from somewhere else is the protection. Saved gold is out of reach of the price, and leaving never asks for one.
- **Two of the three public servers being down, or lying together.** One that answers alone is believed, and so are two that tell the same lie, within the bounds of C25.
- **A silent price.** If our server, or Reflector on the live network, stops, paying in stops for good on these contracts. One public server that gives another price than the others for the same moment stops the copying for as long as it does so, because then nobody is believed. The keeper cannot be replaced, so a lost key has the same effect, and so has a keeper that runs out of coins for its fees. Leaving, collecting and knocking go on.
- **Why there is a key at all.** The desk first read Reflector's own feed on the test network. That feed stopped giving a gold price on 28 December 2026. With real money the desk would read Reflector on the live network directly, and this key would not exist.
- **A month in which nobody could pay.** If there is no fresh price until a month is over, or the network is jammed that long, families that had waited lose their bonus without having done anything wrong. Paying early in the month is the protection. The gold is never at risk.
- **The company behind a real gold token.** The test gold has no freeze and no seizure. A real one may: XAUm lets its owner take back a balance.
- **Gold sent straight to the contract** without `fund_pool` or `pay`. It cannot be returned.
- **A public archive with pages missing.** The check on the token issuers (C17) reads the network's history from Horizon. If Horizon had lost an earlier life of an issuer, the check could not see it.
- **A test network reset,** which erases everything on it.
- **An account with no coins for the fee.** Leaving costs well under 1 XLM while the contracts are awake, also when nobody has used them for months, and 0.5 XLM is held back when it opens the family's gold line. Anyone else can pay the fee for the family.
- **Very little use for more than half a year.** Each call adds one day of life, so contracts used once a month run low after about six months, and the network puts them to sleep. The next call wakes them and pays about 2 XLM more for a week of life (our estimate, not measured), and so does every monthly call after it. Anyone can prevent it with `npm run keep-alive`.
- **A paid flood.** Calls that move gold share one total, so somebody willing to outbid everyone can delay them for as long as they pay. The client raises its own offer once, from 0.1 to 1 XLM, when it is crowded out or the queue is full.
- **A slow network in a very short demo month.** The 30 seconds to answer are for demos. In a real month the shop has about a week.
- **One family opening two plans in the same second.** The second one can fail and has to be sent again.
- **A family that knocks after every answer.** It may, until the collection window closes. A shop that answers each time at its leisure needs five answers at most.

## What this review changed

| Before | After |
|---|---|
| Calls named the family and the shop next to a plan number | A plan is found by its family. The shop is read from the plan's own record |
| A plan collected early left its bonus reserved for ever | Every way of closing a plan clears the bonus |
| A payment that bought zero grams counted as a month | It is refused |
| The last payment and the release of the bonus could share a second | Windows no longer touch |
| A very short month gave the shop one second to answer | Never less than 30 seconds |
| A family could knock again and again and hold the bonus back | Knocks are allowed only in the collection window |
| A shop could answer a knock and release the bonus a second later | The family gets a full W to come and collect |

Found later, by letting six families use the test network at once:

| Before | After |
|---|---|
| All plans shared one running number, so families joining together blocked each other | Each family counts its own plans |

Found later, by reading the finished code against this page:

| Before | After |
|---|---|
| A payment took whatever month came next, so sending it twice could pay two | It names its month (C23) |
| A price near zero could fill a plan beyond what an account can receive | The plan has a limit (C24) |

Found later, by an audit of the finished contracts:

| Before | After |
|---|---|
| After months of silence the first call paid for all the silent days, up to 45 XLM | It pays for one day, 0.47 XLM measured after about 173 days |
| A family could pay everything in the last week and still win the bonus | Each month has to be paid within its month |
| The client signed any inner call the server reported | Only the exact calls that belong to the action (C18) |
| A shop's answer made the plan's record longer and broke a leave already on its way | The record never changes size |
| The check on the token issuers looked only at how they stand today | It reads every transaction on the network from their birth to their lock, and accepts nothing but the known steps |

Found later, when the test network's gold feed went silent on 28 December 2026:

| Before | After |
|---|---|
| The desk read Reflector's feed on the test network. It gave no gold price any more, so nobody could pay | The desk reads our copy of Reflector's live price (C25, C26). The code of the desk, the plan and the faucet did not change |
