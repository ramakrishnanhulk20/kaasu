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
    /// Time of the family's open knock, if any.
    pub knocked_at: Option<u64>,
    /// Time of the shop's latest answer, if any.
    pub answered_at: Option<u64>,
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
    /// A figure that cannot happen: a sum past the largest number, or a
    /// total below one of its parts.
    BooksBroken = 312,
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

/// Lifts the contract instance and its code when they are due, on the same
/// rule as every record.
fn keep_instance(env: &Env) {
    let (threshold, max) = renewal(env);
    env.storage().instance().extend_ttl(threshold, max);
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
    u64::from(plan.terms.months)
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

#[contractimpl]
impl PlanContract {
    /// Fixes the gold token and the gold desk for good. Runs once, at deploy.
    /// Nobody signs.
    pub fn __constructor(env: Env, gold: Address, desk: Address) {
        env.storage()
            .instance()
            .set(&DataKey::Config, &Config { gold, desk });
        store_counters(&env, &Counters { owed: 0, pooled: 0 });
        keep_instance(&env);
    }

    /// Moves `grams` of the shop's own gold into this contract and adds them
    /// to the shop's free pool, where they can back bonuses on new plans.
    /// Gold that reaches this contract any other way joins no pool.
    ///
    /// Signed by `shop`. That one signature covers the single gold transfer
    /// of `grams` from `shop` to this contract.
    ///
    /// Refuses with `BadAmount` when `grams` is not above zero, and with the
    /// gold token's own refusal when the shop holds fewer grams. A refused
    /// call moves nothing.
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
    /// `PoolTooSmall` when it is more than the shop's free pool. A refused
    /// call moves nothing.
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
    /// days, or `bonus_grams` is below zero; `PoolTooSmall` when the bonus is
    /// more than the shop's free pool.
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
            && terms.bonus_grams >= 0;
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
            knocked_at: None,
            answered_at: None,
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
    /// Refuses, checking in this order: `NoSuchPlan` when `family` has no
    /// plan with that number; a missing signature of `family`; `BadAmount`
    /// when `min_grams` is not above zero; `PlanClosed`; `AllPaid`;
    /// `PaymentsOver` from `end`; `NotDueYet`; any refusal of the desk;
    /// `GoldMismatch` when the rise differs from the grams the desk reported
    /// or is zero; `BelowMinimum` when the rise is less than `min_grams`. A
    /// refused payment moves nothing.
    ///
    /// Emits `Paid { family, plan, usd, grams, paid, saved }`. Returns the
    /// grams credited.
    pub fn pay(env: Env, family: Address, plan: u32, min_grams: i128) -> Result<i128, Error> {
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
        record.paid = record.paid.checked_add(1).ok_or(Error::BooksBroken)?;

        store_plan(&env, &family, plan, &record);
        store_shop(&env, &record.shop, &shop);
        store_counters(&env, &counters);
        keep_instance(&env);

        Paid {
            family,
            plan,
            usd: record.terms.monthly_usd,
            grams: rise,
            paid: record.paid,
            saved: record.grams,
        }
        .publish(&env);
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
    ///
    /// The closed plan stays as a record, holding no grams and no bonus.
    /// When it held no grams, no gold moves and no gold line is opened.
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
        let mut shop = load_shop(&env, &record.shop);
        let mut counters = load_counters(&env);
        shop.owed = deduct(shop.owed, grams)?;
        shop.reserved = deduct(shop.reserved, bonus)?;
        shop.free = shop.free.checked_add(bonus).ok_or(Error::BooksBroken)?;
        shop.open_plans = shop.open_plans.checked_sub(1).ok_or(Error::BooksBroken)?;
        counters.owed = deduct(counters.owed, grams)?;
        record.open = false;
        record.grams = 0;
        record.bonus = 0;
        record.knocked_at = None;

        // The plan is stored closed and empty before any gold moves, so no
        // moment exists where gold has gone out while the books still show
        // it owed. A refused transfer undoes the whole call, closing
        // included, and the family keeps its open plan.
        store_plan(&env, &family, plan, &record);
        store_shop(&env, &record.shop, &shop);
        store_counters(&env, &counters);
        keep_instance(&env);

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
