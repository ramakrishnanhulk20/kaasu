#![no_std]
//! Holds each family's saved gold and each shop's bonus pool, in one gold
//! balance.
//!
//! A family and a shop open a plan together. Each month the family pays test
//! dollars; the gold desk turns them into gold held here for the family.
//! There is no owner, no admin and no way to change the code after launch.

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    token::{StellarAssetClient, TokenClient},
    unwrap::UnwrapOptimized,
    Address, Env, IntoVal, Val,
};

/// The most months a plan can run.
pub const MAX_MONTHS: u32 = 11;

/// The shortest month a plan can use, in seconds, so a demo can run a whole
/// plan in under a minute.
pub const MIN_PERIOD_SECS: u64 = 5;

/// The longest month a plan can use, in seconds: 30 days.
pub const MAX_PERIOD_SECS: u64 = 30 * 24 * 60 * 60;

/// The shortest time a shop has to answer a knock, in seconds, however short
/// the plan's month. The time a shop has is `W = max(period_secs / 4,
/// MIN_ANSWER_SECS)`.
pub const MIN_ANSWER_SECS: u64 = 30;

/// The most a plan can pay out: the largest amount one Stellar account can
/// hold of any token, the top of a signed 64-bit number. A plan above it could
/// be opened and never emptied. No honest gold price comes near it, but the
/// price comes from an oracle that somebody else can change.
pub const MAX_PAYOUT: i128 = 9_223_372_036_854_775_807;

/// Written where a time is kept and there is none. No ledger closes at 0.
const NEVER: u64 = 0;

/// What the family and the shop both sign when they open a plan.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    /// Test dollars per payment, 7 decimals. Above zero.
    pub monthly_usd: i128,
    /// Number of payments, 1 to 11.
    pub months: u32,
    /// Length of one month in seconds, 5 seconds to 30 days.
    pub period_secs: u64,
    /// Grams the shop adds when every month is paid. Zero or more, and no
    /// more than the shop's free pool.
    pub bonus_grams: i128,
}

/// One plan, as stored. The family is not a field: it is part of the key the
/// plan is filed under, next to the family's own plan number.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Plan {
    pub shop: Address,
    pub terms: Terms,
    /// Ledger time when the plan opened, in seconds.
    pub start: u64,
    /// Payments made so far.
    pub paid: u32,
    /// Grams saved for the family.
    pub grams: i128,
    /// Bonus grams still reserved from the shop's pool.
    pub bonus: i128,
    /// Time of the family's open knock, 0 when none is open. Both times are
    /// plain numbers and not optional ones, because a record that grows makes
    /// a call fail that was prepared just before it grew.
    pub knocked_at: u64,
    /// Time of the shop's latest answer, 0 when it has never answered.
    pub answered_at: u64,
    pub open: bool,
}

/// One shop's figures. All zero for a shop the contract has never seen.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Shop {
    /// Pool grams not promised to any plan.
    pub free: i128,
    /// Pool grams promised as bonuses on open plans.
    pub reserved: i128,
    /// Grams saved by families on this shop's open plans.
    pub owed: i128,
    pub open_plans: u32,
}

/// Contract-wide figures, with the gold really held beside them.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Totals {
    /// Grams saved by all families on open plans.
    pub owed: i128,
    /// Grams in all shop pools, free and reserved.
    pub pooled: i128,
    /// The contract's real gold balance, read from the gold token.
    pub held: i128,
}

/// The two addresses fixed at deploy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub gold: Address,
    pub desk: Address,
}

/// Running totals as stored. `Totals` adds the real gold balance to these.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Counters {
    pub owed: i128,
    pub pooled: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// No plan has this number.
    NoSuchPlan = 301,
    /// The plan is closed.
    PlanClosed = 302,
    /// The family and the shop are the same address.
    SameParty = 303,
    /// A term is outside its limits.
    BadTerms = 304,
    /// The shop's free pool cannot cover the bonus.
    PoolTooSmall = 305,
    /// The next payment is not due yet.
    NotDueYet = 306,
    /// The plan's last month has ended.
    PaymentsOver = 307,
    /// Every month is already paid.
    AllPaid = 308,
    /// The contract's gold rose by a different amount than the desk
    /// reported, or did not rise at all.
    GoldMismatch = 309,
    /// The payment bought fewer grams than the family's minimum.
    BelowMinimum = 310,
    /// An amount is not above zero.
    BadAmount = 311,
    /// A figure that cannot happen: a sum past the largest number, a total
    /// below one of its parts, or a missed-answer claim worth nothing.
    BooksBroken = 312,
    /// The grams named are not the plan's payout.
    WrongAmount = 313,
    /// The plan has nothing to pay out.
    NothingSaved = 314,
    /// Not every month is paid.
    NotAllPaid = 315,
    /// The plan has no bonus reserved.
    NoBonus = 316,
    /// A knock is already open.
    AlreadyKnocked = 317,
    /// No knock is open.
    NoKnock = 318,
    /// A knock is open.
    KnockOpen = 319,
    /// The window for this call has not opened yet.
    TooEarly = 320,
    /// The window for this call has closed.
    TooLate = 321,
    /// The payment names a month that is already paid, or skips one.
    WrongMonth = 322,
    /// The plan would hold more than one account can receive.
    TooMuchGold = 323,
}

/// Where the plan contract keeps its records. `Config` lives in instance
/// storage. Everything else is persistent, because a record that expired for
/// good would lose a family's gold. A write lifts each record it touches,
/// and the instance, to the network maximum once about a day has passed
/// since they were last there.
///
/// No key depends on a number other families can move, so a call names the
/// same records however many families act at the same moment.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    Counters,
    /// A family's plan by that family's own number, counting from 1.
    Plan(Address, u32),
    Shop(Address),
    /// How many plans a family has joined, which is also its latest number.
    PlanCount(Address),
}

/// The one gold desk call the plan makes.
#[contractclient(name = "DeskClient")]
pub trait Desk {
    fn buy(env: Env, payer: Address, usd: i128, min_grams: i128, to: Address) -> i128;
}

/// Published when a plan opens.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Joined {
    #[topic]
    pub family: Address,
    #[topic]
    pub shop: Address,
    /// The family's own number for the new plan.
    pub plan: u32,
    pub terms: Terms,
}

/// Published after each payment, with figures read back after the change.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Paid {
    #[topic]
    pub family: Address,
    /// The family's own number for the plan paid.
    #[topic]
    pub plan: u32,
    /// Dollars paid this time.
    pub usd: i128,
    /// Grams credited this time.
    pub grams: i128,
    /// Payments made so far, this one included.
    pub paid: u32,
    /// Grams saved on the plan after this payment.
    pub saved: i128,
}

/// Published when a shop adds gold to its free pool, with the pool read back
/// after the change.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Funded {
    #[topic]
    pub shop: Address,
    /// Grams added this time.
    pub grams: i128,
    /// The shop's free pool after this call.
    pub free: i128,
}

/// Published when a shop takes gold back from its free pool, with the pool
/// read back after the change.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub shop: Address,
    /// Grams sent back to the shop this time.
    pub grams: i128,
    /// The shop's free pool after this call.
    pub free: i128,
}

/// Published when a family closes a plan and takes its gold home.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Left {
    #[topic]
    pub family: Address,
    /// The family's own number for the plan closed.
    #[topic]
    pub plan: u32,
    /// The plan's shop, whose free pool took the bonus back.
    pub shop: Address,
    /// Grams sent to the family.
    pub grams: i128,
    /// Bonus grams returned to the shop's free pool.
    pub bonus_returned: i128,
}

/// Published when a family collects its jewellery and the plan's gold goes
/// to the shop.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Collected {
    #[topic]
    pub family: Address,
    /// The family's own number for the plan closed.
    #[topic]
    pub plan: u32,
    #[topic]
    pub shop: Address,
    /// The family's part of the payout: the grams saved on the plan.
    pub grams: i128,
    /// The bonus part of the payout: the bonus still reserved when every
    /// month was paid, otherwise 0.
    pub bonus: i128,
}

/// Published when a family that paid every month asks the shop to answer.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Knocked {
    #[topic]
    pub family: Address,
    /// The family's own number for the plan.
    #[topic]
    pub plan: u32,
    #[topic]
    pub shop: Address,
    /// The first second the shop's answer is too late.
    pub answer_by: u64,
}

/// Published when the shop answers the family's open knock.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Answered {
    #[topic]
    pub family: Address,
    /// The family's own number for the plan.
    #[topic]
    pub plan: u32,
    #[topic]
    pub shop: Address,
}

/// Published when a family whose knock went unanswered closes the plan and
/// takes its grams and the bonus home.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimedMissed {
    #[topic]
    pub family: Address,
    /// The family's own number for the plan closed.
    #[topic]
    pub plan: u32,
    #[topic]
    pub shop: Address,
    /// The grams saved on the plan, sent to the family.
    pub grams: i128,
    /// The bonus sent to the family with them.
    pub bonus: i128,
}

/// Published when a plan's reserved bonus goes back to the shop's free pool:
/// because the shop released it, or because a month was paid late.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BonusReleased {
    #[topic]
    pub family: Address,
    /// The family's own number for the plan.
    #[topic]
    pub plan: u32,
    #[topic]
    pub shop: Address,
    /// Bonus grams moved from reserved to free.
    pub bonus: i128,
}

#[contract]
pub struct PlanContract;

/// The addresses fixed at deploy. Only the constructor writes them and
/// nothing removes them, so they are always there; if they somehow were not,
/// the call stops rather than guess an address.
fn load_config(env: &Env) -> Config {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .unwrap_optimized()
}

/// About one day of 5-second ledgers. A record is renewed only once this
/// many ledgers have passed since it was last at the longest life, so most
/// calls carry no storage rent and the fee a simulation quotes still holds a
/// few seconds later. Right after any write a record still has at least
/// about 179 days left, so a record in use never gets near its end.
const RENEW_AFTER_LEDGERS: u32 = 17_280;

/// The most life one call buys for the contract's own code and instance:
/// just over a day. After months of silence the first family back pays for one
/// day and not for all the quiet ones, so coming back never costs more than a
/// normal day does. Anyone can lift the contracts to the longest life at any
/// time, without permission.
pub const TOP_UP_LEDGERS: u32 = 17_281;

/// The remaining life at or below which a record is renewed, and the life it
/// is renewed to. The network renews when the remaining life equals the
/// threshold too, so the threshold sits one ledger under
/// `max - RENEW_AFTER_LEDGERS`: 17,280 ledgers after a renewal nothing
/// happens, at 17,281 the record is renewed. A new record starts at the
/// network's minimum life, far below the threshold, so it always goes
/// straight to the maximum. Should the network's longest life ever be
/// shorter than a day, every write renews.
fn renewal(env: &Env) -> (u32, u32) {
    let max = env.storage().max_ttl();
    let threshold = max
        .checked_sub(RENEW_AFTER_LEDGERS)
        .and_then(|left| left.checked_sub(1))
        .unwrap_or(max);
    (threshold, max)
}

/// Writes a persistent record and lifts its life when it is due, so a record
/// that matters is never archived between visits.
fn save<V: IntoVal<Env, Val>>(env: &Env, key: &DataKey, value: &V) {
    let records = env.storage().persistent();
    records.set(key, value);
    let (threshold, max) = renewal(env);
    records.extend_ttl(key, threshold, max);
}

/// Buys one day of life for the instance and its code once a day is missing,
/// and never more than that in one call.
fn keep_instance(env: &Env) {
    let max = env.storage().max_ttl();
    env.storage()
        .instance()
        .extend_ttl_with_limits(max, TOP_UP_LEDGERS, TOP_UP_LEDGERS);
}

/// Lifts the new instance and its code to the longest life, so the deployer
/// pays for the first long stretch and not the first person to use the
/// contract.
fn start_instance(env: &Env) {
    let max = env.storage().max_ttl();
    env.storage().instance().extend_ttl(max, max);
}

fn load_plan(env: &Env, family: &Address, number: u32) -> Result<Plan, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Plan(family.clone(), number))
        .ok_or(Error::NoSuchPlan)
}

fn store_plan(env: &Env, family: &Address, number: u32, plan: &Plan) {
    save(env, &DataKey::Plan(family.clone(), number), plan);
}

fn load_plan_count(env: &Env, family: &Address) -> u32 {
    env.storage()
        .persistent()
        .get(&DataKey::PlanCount(family.clone()))
        .unwrap_or(0)
}

fn load_shop(env: &Env, shop: &Address) -> Shop {
    env.storage()
        .persistent()
        .get(&DataKey::Shop(shop.clone()))
        .unwrap_or(Shop {
            free: 0,
            reserved: 0,
            owed: 0,
            open_plans: 0,
        })
}

fn store_shop(env: &Env, shop: &Address, record: &Shop) {
    save(env, &DataKey::Shop(shop.clone()), record);
}

/// The constructor writes the counters and nothing removes them. Falling
/// back to zero totals would hide gold already owed, so a missing record
/// stops the call instead.
fn load_counters(env: &Env) -> Counters {
    env.storage()
        .persistent()
        .get(&DataKey::Counters)
        .unwrap_optimized()
}

fn store_counters(env: &Env, counters: &Counters) {
    save(env, &DataKey::Counters, counters);
}

/// The first second after the last month: `start + months * period_secs`.
fn plan_end(plan: &Plan) -> Option<u64> {
    month_end(plan, plan.terms.months)
}

/// The first second after month `month`, counted from 1:
/// `start + month * period_secs`. A payment for it from this second on is
/// late: it still buys gold, and the bonus is lost.
fn month_end(plan: &Plan, month: u32) -> Option<u64> {
    u64::from(month)
        .checked_mul(plan.terms.period_secs)
        .and_then(|span| plan.start.checked_add(span))
}

/// The first second the next payment is accepted:
/// `start + paid * period_secs`.
fn next_due(plan: &Plan) -> Option<u64> {
    u64::from(plan.paid)
        .checked_mul(plan.terms.period_secs)
        .and_then(|span| plan.start.checked_add(span))
}

/// W, the time a shop has to answer a knock:
/// `max(period_secs / 4, MIN_ANSWER_SECS)`. A quarter month and a floor
/// cannot pass the largest number, so this needs no check.
fn answer_secs(plan: &Plan) -> u64 {
    (plan.terms.period_secs / 4).max(MIN_ANSWER_SECS)
}

/// The close of collection, `end + 4 * W`: the first second a family can
/// no longer knock, and the earliest a shop can release the bonus of a plan
/// where every month was paid.
fn collection_close(plan: &Plan) -> Option<u64> {
    answer_secs(plan)
        .checked_mul(4)
        .and_then(|span| plan_end(plan)?.checked_add(span))
}

/// `total - part` for a figure in the books. Every such total is a sum of
/// parts that are never below zero, so a part larger than its total means
/// the books no longer match the plans, and the call stops instead of
/// writing a negative figure.
fn deduct(total: i128, part: i128) -> Result<i128, Error> {
    total
        .checked_sub(part)
        .filter(|left| *left >= 0)
        .ok_or(Error::BooksBroken)
}

/// Where a closing plan's reserved bonus goes.
enum BonusTo {
    /// Back to the shop's free pool, so it can back a new plan.
    Pool,
    /// Out of the contract, in the same transfer as the plan's grams.
    Payout,
}

/// Closes a plan in the books: takes its grams and its bonus off the shop
/// and the totals, leaves it closed and empty with no open knock, and
/// stores the plan, the shop and the totals. Every closing goes through
/// here, so no way out can forget a figure the others lower.
///
/// Called before any gold moves, so no moment exists where gold has gone
/// out while the books still show it owed. A refused transfer afterwards
/// undoes the whole call, closing included.
fn close_plan(
    env: &Env,
    family: &Address,
    number: u32,
    record: &mut Plan,
    bonus_to: BonusTo,
) -> Result<(), Error> {
    let mut shop = load_shop(env, &record.shop);
    let mut counters = load_counters(env);
    shop.owed = deduct(shop.owed, record.grams)?;
    shop.reserved = deduct(shop.reserved, record.bonus)?;
    shop.open_plans = shop.open_plans.checked_sub(1).ok_or(Error::BooksBroken)?;
    counters.owed = deduct(counters.owed, record.grams)?;
    match bonus_to {
        BonusTo::Pool => {
            shop.free = shop
                .free
                .checked_add(record.bonus)
                .ok_or(Error::BooksBroken)?;
        }
        BonusTo::Payout => counters.pooled = deduct(counters.pooled, record.bonus)?,
    }
    record.open = false;
    record.grams = 0;
    record.bonus = 0;
    record.knocked_at = NEVER;

    store_plan(env, family, number, record);
    store_shop(env, &record.shop, &shop);
    store_counters(env, &counters);
    keep_instance(env);
    Ok(())
}

#[contractimpl]
impl PlanContract {
    /// Fixes the gold token and the gold desk for good. Runs once, at deploy.
    /// Nobody signs.
    pub fn __constructor(env: Env, gold: Address, desk: Address) {
        env.storage()
            .instance()
            .set(&DataKey::Config, &Config { gold, desk });
        store_counters(&env, &Counters { owed: 0, pooled: 0 });
        start_instance(&env);
    }

    /// Moves `grams` of the shop's own gold into this contract and adds them
    /// to the shop's free pool, where they can back bonuses on new plans.
    /// Gold that reaches this contract any other way joins no pool.
    ///
    /// Signed by `shop`. That one signature covers the single gold transfer
    /// of `grams` from `shop` to this contract.
    ///
    /// Refuses with `BadAmount` when `grams` is not above zero. The gold
    /// token's own refusals come through, for example when the shop holds
    /// fewer grams or has no gold line. A refused call moves nothing.
    ///
    /// Refuses with `BooksBroken` if the books no longer add up.
    ///
    /// Emits `Funded { shop, grams, free }`. Returns the shop's free pool
    /// after the call.
    pub fn fund_pool(env: Env, shop: Address, grams: i128) -> Result<i128, Error> {
        shop.require_auth();
        if grams <= 0 {
            return Err(Error::BadAmount);
        }

        // The gold token is the Stellar Asset Contract fixed at deploy, which
        // moves exactly the amount asked or refuses. So the pool is credited
        // with `grams` itself, where `pay` has to measure what an outside desk
        // really delivered.
        let gold = TokenClient::new(&env, &load_config(&env).gold);
        gold.transfer(&shop, env.current_contract_address(), &grams);

        let mut pool = load_shop(&env, &shop);
        let mut counters = load_counters(&env);
        pool.free = pool.free.checked_add(grams).ok_or(Error::BooksBroken)?;
        counters.pooled = counters
            .pooled
            .checked_add(grams)
            .ok_or(Error::BooksBroken)?;
        store_shop(&env, &shop, &pool);
        store_counters(&env, &counters);
        keep_instance(&env);

        Funded {
            shop,
            grams,
            free: pool.free,
        }
        .publish(&env);
        Ok(pool.free)
    }

    /// Sends `grams` from the shop's free pool back to the shop. Bonuses
    /// reserved for open plans stay where they are, and no plan changes.
    ///
    /// Signed by `shop`. The transfer out is this contract's own.
    ///
    /// Refuses with `BadAmount` when `grams` is not above zero, and with
    /// `PoolTooSmall` when it is more than the shop's free pool. The gold
    /// token's own refusals come through, for example a shop account with
    /// no gold line, or one that is full. A refused call moves nothing.
    ///
    /// Refuses with `BooksBroken` if the books no longer add up.
    ///
    /// Emits `Withdrawn { shop, grams, free }`. Returns the shop's free pool
    /// after the call.
    pub fn withdraw_pool(env: Env, shop: Address, grams: i128) -> Result<i128, Error> {
        shop.require_auth();
        if grams <= 0 {
            return Err(Error::BadAmount);
        }
        let mut pool = load_shop(&env, &shop);
        if grams > pool.free {
            return Err(Error::PoolTooSmall);
        }

        let mut counters = load_counters(&env);
        pool.free = deduct(pool.free, grams)?;
        counters.pooled = deduct(counters.pooled, grams)?;
        store_shop(&env, &shop, &pool);
        store_counters(&env, &counters);
        keep_instance(&env);

        let gold = TokenClient::new(&env, &load_config(&env).gold);
        gold.transfer(&env.current_contract_address(), &shop, &grams);

        Withdrawn {
            shop,
            grams,
            free: pool.free,
        }
        .publish(&env);
        Ok(pool.free)
    }

    /// Opens a plan between `family` and `shop` on `terms`, starting now.
    /// Moves `bonus_grams` from the shop's free pool to its reserved pool.
    ///
    /// Signed by both `family` and `shop`, each on these exact arguments.
    ///
    /// Refuses with `SameParty` when `family` equals `shop`, checked before
    /// any signature; `BadTerms` when `monthly_usd` is not above zero,
    /// `months` is outside 1 to 11, `period_secs` is outside 5 seconds to 30
    /// days, or `bonus_grams` is below zero or above `MAX_PAYOUT`; `PoolTooSmall` when the bonus is
    /// more than the shop's free pool.
    ///
    /// Refuses with `BooksBroken` if the books no longer add up.
    ///
    /// Emits `Joined { family, shop, plan, terms }`. Returns the family's own
    /// number for the new plan. Each family's numbers start at 1, whatever
    /// other families do.
    pub fn join(env: Env, family: Address, shop: Address, terms: Terms) -> Result<u32, Error> {
        if family == shop {
            return Err(Error::SameParty);
        }
        family.require_auth();
        shop.require_auth();
        let in_range = terms.monthly_usd > 0
            && (1..=MAX_MONTHS).contains(&terms.months)
            && (MIN_PERIOD_SECS..=MAX_PERIOD_SECS).contains(&terms.period_secs)
            && (0..=MAX_PAYOUT).contains(&terms.bonus_grams);
        if !in_range {
            return Err(Error::BadTerms);
        }

        let mut pool = load_shop(&env, &shop);
        pool.free = pool
            .free
            .checked_sub(terms.bonus_grams)
            .filter(|left| *left >= 0)
            .ok_or(Error::PoolTooSmall)?;
        pool.reserved = pool
            .reserved
            .checked_add(terms.bonus_grams)
            .ok_or(Error::BooksBroken)?;

        // Each count grows by one per join, so it reaches the top of its type
        // only after billions of paid joins. Refusing then still beats
        // wrapping to zero and overwriting a record.
        pool.open_plans = pool.open_plans.checked_add(1).ok_or(Error::BooksBroken)?;
        let number = load_plan_count(&env, &family)
            .checked_add(1)
            .ok_or(Error::BooksBroken)?;

        // The bonus only moves inside the shop's own pool, so the totals stay
        // as they are and the join never names them.
        let plan = Plan {
            shop,
            bonus: terms.bonus_grams,
            terms,
            start: env.ledger().timestamp(),
            paid: 0,
            grams: 0,
            knocked_at: NEVER,
            answered_at: NEVER,
            open: true,
        };
        store_shop(&env, &plan.shop, &pool);
        store_plan(&env, &family, number, &plan);
        save(&env, &DataKey::PlanCount(family.clone()), &number);
        keep_instance(&env);

        Joined {
            family,
            shop: plan.shop,
            plan: number,
            terms: plan.terms,
        }
        .publish(&env);
        Ok(number)
    }

    /// Pays one month: buys `monthly_usd` of gold from the desk into this
    /// contract and credits the plan with the rise in the contract's real
    /// gold balance.
    ///
    /// The plan is found under `family` and that family's own number
    /// `plan`. Signed by `family`. That one signature covers the desk's sale
    /// and the single dollar transfer of `monthly_usd` inside it.
    ///
    /// Payment k (counting from 1) is accepted from
    /// `start + (k - 1) * period_secs` and before
    /// `end = start + months * period_secs`, so missed months can be caught
    /// up before the end.
    ///
    /// Month k is on time before `start + k * period_secs`. Paid later, it
    /// buys gold like any other, and a bonus still reserved goes back to the
    /// shop's free pool in this same call. One late month loses the bonus for
    /// good.
    ///
    /// Refuses, checking in this order: `NoSuchPlan` when `family` has no
    /// plan with that number; a missing signature of `family`; `BadAmount`
    /// when `min_grams` is not above zero; `PlanClosed`; `AllPaid`;
    /// `WrongMonth` when `month` is not the next unpaid month, so a payment
    /// sent twice is refused and never pays the month after;
    /// `PaymentsOver` from `end`; `NotDueYet`; any refusal of the desk;
    /// `GoldMismatch` when the rise differs from the grams the desk reported
    /// or is zero; `BelowMinimum` when the rise is less than `min_grams`;
    /// `TooMuchGold` when savings and bonus together would pass `MAX_PAYOUT`.
    /// A refused payment moves nothing.
    ///
    /// Refuses with `BooksBroken` if the books no longer add up.
    ///
    /// Emits `Paid { family, plan, usd, grams, paid, saved }`, and
    /// `BonusReleased { family, plan, shop, bonus }` when the payment was late
    /// and a bonus was lost. Returns the grams credited.
    pub fn pay(
        env: Env,
        family: Address,
        plan: u32,
        month: u32,
        min_grams: i128,
    ) -> Result<i128, Error> {
        // The plan is looked up under the name given before that name must
        // sign: only the family the plan is filed under can pass both.
        let mut record = load_plan(&env, &family, plan)?;
        family.require_auth();
        if min_grams <= 0 {
            return Err(Error::BadAmount);
        }
        if !record.open {
            return Err(Error::PlanClosed);
        }
        if record.paid >= record.terms.months {
            return Err(Error::AllPaid);
        }
        // The family signs for one month by name, so a payment sent twice can
        // never pay the next month too.
        let next = record.paid.checked_add(1).ok_or(Error::BooksBroken)?;
        if month != next {
            return Err(Error::WrongMonth);
        }
        let now = env.ledger().timestamp();
        // An end too late to write down keeps the window shut, not open for
        // ever. A due time too late to write down is simply not due yet.
        let end = plan_end(&record).ok_or(Error::PaymentsOver)?;
        if now >= end {
            return Err(Error::PaymentsOver);
        }
        let due = next_due(&record).ok_or(Error::NotDueYet)?;
        if now < due {
            return Err(Error::NotDueYet);
        }
        // A month end too late to write down has not come yet.
        let late = month_end(&record, month).is_some_and(|end| now >= end);

        // Nothing is stored before the desk returns, because the credit is
        // not known until then. That is safe here: the network refuses any
        // call back into a contract that is already running, so nothing the
        // desk calls can act on this plan mid-payment, and any failure undoes
        // the whole call, the family's dollars included.
        let config = load_config(&env);
        let gold = TokenClient::new(&env, &config.gold);
        let this = env.current_contract_address();
        let before = gold.balance(&this);
        let reported = DeskClient::new(&env, &config.desk).buy(
            &family,
            &record.terms.monthly_usd,
            &min_grams,
            &this,
        );
        let after = gold.balance(&this);

        let rise = after.checked_sub(before).ok_or(Error::GoldMismatch)?;
        if rise <= 0 || rise != reported {
            return Err(Error::GoldMismatch);
        }
        if rise < min_grams {
            return Err(Error::BelowMinimum);
        }

        // Every figure here is part of what the contract owes, which stays
        // within the gold it really holds while the books match the gold.
        // An overflow could only mean they no longer match.
        let mut shop = load_shop(&env, &record.shop);
        let mut counters = load_counters(&env);
        record.grams = record.grams.checked_add(rise).ok_or(Error::BooksBroken)?;
        shop.owed = shop.owed.checked_add(rise).ok_or(Error::BooksBroken)?;
        counters.owed = counters.owed.checked_add(rise).ok_or(Error::BooksBroken)?;
        record.paid = next;
        // One late month loses the bonus for good. It goes back to the shop's
        // free pool here and now, so no later step has to remember why.
        let lost_bonus = if late { record.bonus } else { 0 };
        shop.reserved = deduct(shop.reserved, lost_bonus)?;
        shop.free = shop
            .free
            .checked_add(lost_bonus)
            .ok_or(Error::BooksBroken)?;
        record.bonus = deduct(record.bonus, lost_bonus)?;
        let payout = record
            .grams
            .checked_add(record.bonus)
            .ok_or(Error::BooksBroken)?;
        if payout > MAX_PAYOUT {
            return Err(Error::TooMuchGold);
        }

        store_plan(&env, &family, plan, &record);
        store_shop(&env, &record.shop, &shop);
        store_counters(&env, &counters);
        keep_instance(&env);

        Paid {
            family: family.clone(),
            plan,
            usd: record.terms.monthly_usd,
            grams: rise,
            paid: record.paid,
            saved: record.grams,
        }
        .publish(&env);
        if lost_bonus > 0 {
            BonusReleased {
                family,
                plan,
                shop: record.shop,
                bonus: lost_bonus,
            }
            .publish(&env);
        }
        Ok(rise)
    }

    /// Closes `family`'s plan with that family's own number `plan` and sends
    /// every gram saved on it to the family. The bonus reserved for the plan
    /// goes back to the shop's free pool, never to the family. Allowed at
    /// any second while the plan is open, before or after its end, whether
    /// or not every month was paid, whatever the shop has done.
    ///
    /// Signed by `family`. When the family is an account with no gold line,
    /// the same signature opens one. The transfer out is this contract's
    /// own. Reads no price and calls nothing but the gold token.
    ///
    /// Refuses, checking in this order: `NoSuchPlan` when `family` has no
    /// plan with that number; a missing signature of `family`; `PlanClosed`.
    /// The gold token's own refusals come through, for example a family
    /// account that cannot pay for a gold line, or one that is full.
    ///
    /// Refuses with `BooksBroken` if the books no longer add up.
    ///
    /// The closed plan stays as a record, holding no grams, no bonus and no
    /// knock. When it held no grams, no gold moves and no gold line is
    /// opened.
    ///
    /// Emits `Left { family, plan, shop, grams, bonus_returned }`. Returns
    /// the grams sent.
    pub fn leave(env: Env, family: Address, plan: u32) -> Result<i128, Error> {
        let mut record = load_plan(&env, &family, plan)?;
        family.require_auth();
        if !record.open {
            return Err(Error::PlanClosed);
        }

        let grams = record.grams;
        let bonus = record.bonus;
        close_plan(&env, &family, plan, &mut record, BonusTo::Pool)?;

        if grams > 0 {
            let gold = StellarAssetClient::new(&env, &load_config(&env).gold);
            gold.trust(&family);
            gold.transfer(&env.current_contract_address(), &family, &grams);
        }

        Left {
            family,
            plan,
            shop: record.shop,
            grams,
            bonus_returned: bonus,
        }
        .publish(&env);
        Ok(grams)
    }

    /// Closes `family`'s plan with that family's own number `plan` on
    /// collection day: the family takes its jewellery and the plan's gold
    /// goes to the shop. The payout is the grams saved, plus the bonus still
    /// reserved when every month was paid. A bonus that does not go along
    /// goes back to the shop's free pool. Allowed at any second while the
    /// plan is open, a knock open or not.
    ///
    /// Signed by both `family` and the plan's own shop, each on these exact
    /// arguments. When the shop is an account with no gold line, the shop's
    /// signature opens one. The transfer out is this contract's own.
    ///
    /// Refuses, checking in this order: `NoSuchPlan` when `family` has no
    /// plan with that number; a missing signature of `family` or of the
    /// plan's shop; `PlanClosed`; `NothingSaved` when the payout is 0;
    /// `WrongAmount` when `grams` is not exactly the payout. The gold token's
    /// own refusals come through, for example a shop account that cannot pay
    /// for a gold line, or one that is full.
    ///
    /// Refuses with `BooksBroken` if the books no longer add up.
    ///
    /// The closed plan stays as a record, holding no grams, no bonus and no
    /// knock.
    ///
    /// Emits `Collected { family, plan, shop, grams, bonus }`. Returns the
    /// payout.
    pub fn collect(env: Env, family: Address, plan: u32, grams: i128) -> Result<i128, Error> {
        let mut record = load_plan(&env, &family, plan)?;
        family.require_auth();
        record.shop.require_auth();
        if !record.open {
            return Err(Error::PlanClosed);
        }

        // Only the bonus still reserved can go along, so a bonus the shop
        // has already taken back is never paid out a second time.
        let every_month_paid = record.paid >= record.terms.months;
        let (bonus, bonus_to) = if every_month_paid {
            (record.bonus, BonusTo::Payout)
        } else {
            (0, BonusTo::Pool)
        };
        let saved = record.grams;
        let payout = saved.checked_add(bonus).ok_or(Error::BooksBroken)?;
        if payout <= 0 {
            return Err(Error::NothingSaved);
        }
        // Both parties signed this figure, so the shop knows the exact
        // grams it is taking before it hands over the jewellery.
        if grams != payout {
            return Err(Error::WrongAmount);
        }

        close_plan(&env, &family, plan, &mut record, bonus_to)?;

        let gold = StellarAssetClient::new(&env, &load_config(&env).gold);
        gold.trust(&record.shop);
        gold.transfer(&env.current_contract_address(), &record.shop, &payout);

        Collected {
            family,
            plan,
            shop: record.shop,
            grams: saved,
            bonus,
        }
        .publish(&env);
        Ok(payout)
    }

    /// Asks the shop to answer, on a plan where every month is paid and a
    /// bonus is still reserved. A shop that does not answer within `W`
    /// seconds lets the family take its grams and the bonus with
    /// `claim_missed`.
    ///
    /// `end` is `start + months * period_secs` and `W` is
    /// `max(period_secs / 4, MIN_ANSWER_SECS)`. A knock is accepted from
    /// `end` and before `end + 4 * W`, the close of collection. The family
    /// may knock again after each answer.
    ///
    /// Signed by `family`.
    ///
    /// Refuses, checking in this order: `NoSuchPlan`; a missing signature of
    /// `family`; `PlanClosed`; `NotAllPaid`; `NoBonus`; `AlreadyKnocked`;
    /// `TooEarly` before `end`; `TooLate` from the close of collection.
    ///
    /// Emits `Knocked { family, plan, shop, answer_by }`. Returns
    /// `answer_by`, the first second the shop's answer is too late: now
    /// plus `W`.
    pub fn knock(env: Env, family: Address, plan: u32) -> Result<u64, Error> {
        let mut record = load_plan(&env, &family, plan)?;
        family.require_auth();
        if !record.open {
            return Err(Error::PlanClosed);
        }
        if record.paid < record.terms.months {
            return Err(Error::NotAllPaid);
        }
        if record.bonus <= 0 {
            return Err(Error::NoBonus);
        }
        if record.knocked_at != NEVER {
            return Err(Error::AlreadyKnocked);
        }
        let now = env.ledger().timestamp();
        // A time too late to write down keeps the window shut, never open
        // for ever: an end that cannot be written has not come yet, and a
        // close or a deadline that cannot be written has already passed.
        let end = plan_end(&record).ok_or(Error::TooEarly)?;
        if now < end {
            return Err(Error::TooEarly);
        }
        let close = collection_close(&record).ok_or(Error::TooLate)?;
        if now >= close {
            return Err(Error::TooLate);
        }
        let answer_by = now
            .checked_add(answer_secs(&record))
            .ok_or(Error::TooLate)?;

        // A knock moves no gold and no pool, so only the plan is written and
        // the call never meets other families' calls at the same shop.
        record.knocked_at = now;
        store_plan(&env, &family, plan, &record);
        keep_instance(&env);

        Knocked {
            family,
            plan,
            shop: record.shop,
            answer_by,
        }
        .publish(&env);
        Ok(answer_by)
    }

    /// Answers the family's open knock and clears it. The family then has
    /// at least `W` seconds to come and collect before the shop may release
    /// the bonus.
    ///
    /// Signed by the plan's own shop.
    ///
    /// Refuses, checking in this order: `NoSuchPlan`; a missing signature of
    /// the plan's shop; `PlanClosed`; `NoKnock`; `TooLate` from `W` seconds
    /// after the knock.
    ///
    /// Emits `Answered { family, plan, shop }`.
    pub fn answer(env: Env, family: Address, plan: u32) -> Result<(), Error> {
        let mut record = load_plan(&env, &family, plan)?;
        record.shop.require_auth();
        if !record.open {
            return Err(Error::PlanClosed);
        }
        if record.knocked_at == NEVER {
            return Err(Error::NoKnock);
        }
        let now = env.ledger().timestamp();
        // The answer window ends at the very second the claim window opens,
        // so the two can never both be open in one ledger.
        let answer_by = record
            .knocked_at
            .checked_add(answer_secs(&record))
            .ok_or(Error::TooLate)?;
        if now >= answer_by {
            return Err(Error::TooLate);
        }

        record.knocked_at = NEVER;
        record.answered_at = now;
        store_plan(&env, &family, plan, &record);
        keep_instance(&env);

        Answered {
            family,
            plan,
            shop: record.shop,
        }
        .publish(&env);
        Ok(())
    }

    /// Closes the plan once the shop has left the family's knock unanswered
    /// for `W` seconds, and sends the family every gram saved plus the
    /// bonus, in one transfer. The claim never expires.
    ///
    /// Signed by `family`. When the family is an account with no gold line,
    /// the same signature opens one. The transfer out is this contract's
    /// own.
    ///
    /// Refuses, checking in this order: `NoSuchPlan`; a missing signature of
    /// `family`; `PlanClosed`; `NoKnock`; `TooEarly` before `W` seconds
    /// after the knock. The gold token's own refusals come through, for
    /// example a family account that cannot pay for a gold line, or one that
    /// is full.
    ///
    /// Refuses with `BooksBroken` if the books no longer add up.
    ///
    /// The closed plan stays as a record, holding no grams, no bonus and no
    /// knock.
    ///
    /// Emits `ClaimedMissed { family, plan, shop, grams, bonus }`. Returns
    /// the grams plus the bonus.
    pub fn claim_missed(env: Env, family: Address, plan: u32) -> Result<i128, Error> {
        let mut record = load_plan(&env, &family, plan)?;
        family.require_auth();
        if !record.open {
            return Err(Error::PlanClosed);
        }
        if record.knocked_at == NEVER {
            return Err(Error::NoKnock);
        }
        let now = env.ledger().timestamp();
        // No end to this window: a shop that let the knock pass cannot run
        // the clock out on the family.
        let missed_from = record
            .knocked_at
            .checked_add(answer_secs(&record))
            .ok_or(Error::TooEarly)?;
        if now < missed_from {
            return Err(Error::TooEarly);
        }

        // A knock opens only with every month paid and a bonus reserved, and
        // nothing lowers the bonus while it stays open, so the sum is above
        // zero. If it ever were not, the books no longer match the plans.
        let grams = record.grams;
        let bonus = record.bonus;
        let sum = grams
            .checked_add(bonus)
            .filter(|sum| *sum > 0)
            .ok_or(Error::BooksBroken)?;

        close_plan(&env, &family, plan, &mut record, BonusTo::Payout)?;

        let gold = StellarAssetClient::new(&env, &load_config(&env).gold);
        gold.trust(&family);
        gold.transfer(&env.current_contract_address(), &family, &sum);

        ClaimedMissed {
            family,
            plan,
            shop: record.shop,
            grams,
            bonus,
        }
        .publish(&env);
        Ok(sum)
    }

    /// Moves the plan's reserved bonus back to the shop's free pool once
    /// the family can no longer earn it. The plan stays open with its
    /// grams, and no gold moves.
    ///
    /// With months missing, allowed from the second the next unpaid month is
    /// over, because no later payment can earn the bonus. With every month paid,
    /// allowed while no knock is open, from the close of collection
    /// (`end + 4 * W`) or from `W` seconds after the shop's latest answer,
    /// whichever is later.
    ///
    /// Signed by the plan's own shop.
    ///
    /// Refuses, checking in this order: `NoSuchPlan`; a missing signature of
    /// the plan's shop; `PlanClosed`; `NoBonus`; then, with months missing,
    /// `TooEarly`; with every month paid, `KnockOpen`, then `TooEarly`.
    ///
    /// Refuses with `BooksBroken` if the books no longer add up.
    ///
    /// Emits `BonusReleased { family, plan, shop, bonus }`. Returns the
    /// bonus.
    pub fn release_bonus(env: Env, family: Address, plan: u32) -> Result<i128, Error> {
        let mut record = load_plan(&env, &family, plan)?;
        record.shop.require_auth();
        if !record.open {
            return Err(Error::PlanClosed);
        }
        let bonus = record.bonus;
        if bonus <= 0 {
            return Err(Error::NoBonus);
        }
        let now = env.ledger().timestamp();
        // A time too late to write down has not come yet, so the bonus
        // stays reserved rather than being freed early.
        let release_from = if record.paid < record.terms.months {
            // Once a month is over unpaid, nothing can earn the bonus any
            // more, so the shop does not have to wait for the end.
            let missed = record.paid.checked_add(1).ok_or(Error::BooksBroken)?;
            month_end(&record, missed).ok_or(Error::TooEarly)?
        } else {
            // With every month paid the family may still knock, so the shop
            // waits out the whole collection and, after its latest answer,
            // one more answer time for the family to come and collect.
            if record.knocked_at != NEVER {
                return Err(Error::KnockOpen);
            }
            let close = collection_close(&record).ok_or(Error::TooEarly)?;
            // A shop that never answered has 0 here, which is long past.
            let after_answer = record
                .answered_at
                .checked_add(answer_secs(&record))
                .ok_or(Error::TooEarly)?;
            close.max(after_answer)
        };
        if now < release_from {
            return Err(Error::TooEarly);
        }

        let mut shop = load_shop(&env, &record.shop);
        shop.reserved = deduct(shop.reserved, bonus)?;
        shop.free = shop.free.checked_add(bonus).ok_or(Error::BooksBroken)?;
        record.bonus = 0;

        // The bonus only moves inside the shop's own pool, so the totals stay
        // as they are and the release never names them.
        store_plan(&env, &family, plan, &record);
        store_shop(&env, &record.shop, &shop);
        keep_instance(&env);

        BonusReleased {
            family,
            plan,
            shop: record.shop,
            bonus,
        }
        .publish(&env);
        Ok(bonus)
    }

    /// Returns `family`'s plan with that family's own number `plan`. Nobody
    /// signs.
    ///
    /// Refuses with `NoSuchPlan` when `family` has no plan with that number.
    pub fn get_plan(env: Env, family: Address, plan: u32) -> Result<Plan, Error> {
        load_plan(&env, &family, plan)
    }

    /// Returns how many plans `family` has joined, which is also its latest
    /// plan number: its plans are 1 to this. 0 for a family never seen.
    /// Nobody signs.
    pub fn plan_count(env: Env, family: Address) -> u32 {
        load_plan_count(&env, &family)
    }

    /// Returns a shop's figures, all zero for a shop never seen. Nobody
    /// signs.
    pub fn get_shop(env: Env, shop: Address) -> Shop {
        load_shop(&env, &shop)
    }

    /// Returns the gold owed to families and pooled by shops, beside the
    /// gold this contract really holds. Nobody signs.
    pub fn totals(env: Env) -> Totals {
        let counters = load_counters(&env);
        let held = TokenClient::new(&env, &load_config(&env).gold)
            .balance(&env.current_contract_address());
        Totals {
            owed: counters.owed,
            pooled: counters.pooled,
            held,
        }
    }

    /// Returns the addresses fixed at deploy. Nobody signs.
    pub fn config(env: Env) -> Config {
        load_config(&env)
    }
}
