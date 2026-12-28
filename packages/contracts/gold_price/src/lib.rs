#![no_std]
//! The gold price of Reflector on Stellar's live network, copied to the test
//! network by one keeper and read by the gold desk in Reflector's own shape.
//!
//! The keeper's key is the weakest point of the product, so it can do one
//! thing only: post a gold price above zero, not from the future, at most
//! 900 seconds old, at least 240 seconds newer than the last one, at least
//! 240 seconds of ledger time after the last post, and within a tenth of the
//! last one unless it is stamped more than a day later. Nobody can change the
//! keeper or the code, and only the last price is kept.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short,
    unwrap::UnwrapOptimized, Address, Env, Symbol,
};

/// The oldest price taken, in seconds, the same limit the desk sells at.
/// Exactly this age is still taken.
pub const MAX_PRICE_AGE_SECS: u64 = 900;

/// A new price must be stamped at least this much later than the last.
/// Reflector publishes every 300 seconds, so one live round always clears it.
pub const MIN_STEP_SECS: u64 = 240;

/// A post must come at least this long after the last one, or after the
/// deploy, by the network's clock. The stamps are the signer's to choose, so
/// only the ledger's own time keeps a stolen key to one move per four minutes.
pub const MIN_POST_GAP_SECS: u64 = 240;

/// After this long without a price, any price above zero is taken, as when
/// the gold market reopens after a weekend. Up to it, a price may move by a
/// tenth of the last one at most.
pub const FREE_JUMP_AFTER_SECS: u64 = 86_400;

/// A price may move by the last price divided by this: one tenth.
const MAX_JUMP_DIVISOR: i128 = 10;

/// The scale of every price: dollars per troy ounce with 14 decimals, as the
/// live feed reports it and as the desk insists.
pub const PRICE_DECIMALS: u32 = 14;

/// The most life one post buys for the contract's own code and instance:
/// just over a day, the same as the other three contracts. After months of
/// silence the first post back pays for one day, not for all the quiet ones.
pub const TOP_UP_LEDGERS: u32 = 17_281;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The price is not above zero.
    BadPrice = 401,
    /// The price is stamped later than the ledger time.
    FuturePrice = 402,
    /// The price is more than 900 seconds old.
    OldPrice = 403,
    /// The price is less than 240 seconds newer than the last one.
    NotNewer = 404,
    /// The price is more than a tenth away from the last one, within a day of it.
    TooFar = 405,
    /// Less than 240 seconds of ledger time have passed since the last post, or since the deploy.
    TooSoon = 406,
}

/// Reflector's asset type, copied from its source (`oracle/src/types.rs`).
/// Only `Asset::Other(symbol_short!("XAU"))` has a price here.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// Reflector's price record, copied from its source (`oracle/src/types.rs`).
/// `timestamp` is in seconds, the same unit as the ledger time.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// Where the contract keeps its three records, all in instance storage, so
/// the price lives exactly as long as the contract does. `PostedAt` is the
/// ledger time of the last post, or of the deploy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Keeper,
    Last,
    PostedAt,
}

/// Published once per accepted post, with the price as stored.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Posted {
    pub price: i128,
    pub timestamp: u64,
}

#[contract]
pub struct GoldPrice;

/// Fixed in the constructor and never removed, so always there; if it
/// somehow were not, the call stops rather than guess.
fn keeper_of(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Keeper)
        .unwrap_optimized()
}

/// Written in the constructor and replaced by each post, never removed.
fn last_of(env: &Env) -> PriceData {
    env.storage()
        .instance()
        .get(&DataKey::Last)
        .unwrap_optimized()
}

/// Written in the constructor and by each post, never removed.
fn posted_at(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::PostedAt)
        .unwrap_optimized()
}

/// The rules every price meets on its own: above zero, not ahead of the
/// ledger, at most 900 seconds behind it.
fn check_fresh(env: &Env, next: &PriceData) -> Result<(), Error> {
    if next.price <= 0 {
        return Err(Error::BadPrice);
    }
    // Both times are seconds. The subtraction fails exactly when the price is
    // stamped later than now, which also catches a feed sending milliseconds.
    let age = env
        .ledger()
        .timestamp()
        .checked_sub(next.timestamp)
        .ok_or(Error::FuturePrice)?;
    if age > MAX_PRICE_AGE_SECS {
        return Err(Error::OldPrice);
    }
    Ok(())
}

/// The rules a price meets against the last one: stamped 240 seconds later,
/// posted 240 seconds of ledger time later, and within a tenth of it unless
/// the stamps lie more than a day apart.
fn check_step(env: &Env, last: &PriceData, next: &PriceData) -> Result<(), Error> {
    let gap = next
        .timestamp
        .checked_sub(last.timestamp)
        .ok_or(Error::NotNewer)?;
    if gap < MIN_STEP_SECS {
        return Err(Error::NotNewer);
    }
    // The ledger never runs backwards, so a failed subtraction cannot happen;
    // if it did, the post is refused rather than let through.
    let since = env
        .ledger()
        .timestamp()
        .checked_sub(posted_at(env))
        .ok_or(Error::TooSoon)?;
    if since < MIN_POST_GAP_SECS {
        return Err(Error::TooSoon);
    }
    if gap > FREE_JUMP_AFTER_SECS {
        return Ok(());
    }
    // Both prices are above zero, so the larger minus the smaller always fits.
    // Dividing the last price, rather than multiplying the jump, cannot
    // overflow, and rounding it down refuses exactly what is above a tenth.
    let jump = if next.price >= last.price {
        next.price.checked_sub(last.price)
    } else {
        last.price.checked_sub(next.price)
    }
    .ok_or(Error::TooFar)?;
    let limit = last
        .price
        .checked_div(MAX_JUMP_DIVISOR)
        .ok_or(Error::TooFar)?;
    if jump > limit {
        return Err(Error::TooFar);
    }
    Ok(())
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
/// pays for the first long stretch and not the keeper's first post.
fn start_instance(env: &Env) {
    let max = env.storage().max_ttl();
    env.storage().instance().extend_ttl(max, max);
}

#[contractimpl]
impl GoldPrice {
    /// Fixes the keeper for good and stores the first price, with the ledger
    /// time as the time of the last post. Runs once, at deploy.
    ///
    /// Nobody signs. Refuses, checking in this order: `BadPrice` when `price`
    /// is not above zero; `FuturePrice` when `timestamp` is later than the
    /// ledger time; `OldPrice` when it is more than 900 seconds old.
    pub fn __constructor(
        env: Env,
        keeper: Address,
        price: i128,
        timestamp: u64,
    ) -> Result<(), Error> {
        let first = PriceData { price, timestamp };
        check_fresh(&env, &first)?;
        let records = env.storage().instance();
        records.set(&DataKey::Keeper, &keeper);
        records.set(&DataKey::Last, &first);
        records.set(&DataKey::PostedAt, &env.ledger().timestamp());
        start_instance(&env);
        Ok(())
    }

    /// Replaces the last gold price with `price` at `timestamp`.
    ///
    /// Signed by the keeper, and by nobody else. Refuses, checking in this
    /// order: `BadPrice` when `price` is not above zero; `FuturePrice` when
    /// `timestamp` is later than the ledger time; `OldPrice` when it is more
    /// than 900 seconds old; `NotNewer` when it is less than 240 seconds
    /// after the last price's; `TooSoon` when less than 240 seconds of ledger
    /// time have passed since the last post or the deploy; `TooFar` when
    /// `price` is more than a tenth of the last price away from it and at
    /// most 86,400 seconds lie between their stamps. A refused post changes
    /// nothing.
    ///
    /// Emits `Posted { price, timestamp }`.
    pub fn post(env: Env, price: i128, timestamp: u64) -> Result<(), Error> {
        keeper_of(&env).require_auth();
        let next = PriceData { price, timestamp };
        check_fresh(&env, &next)?;
        check_step(&env, &last_of(&env), &next)?;
        let records = env.storage().instance();
        records.set(&DataKey::Last, &next);
        records.set(&DataKey::PostedAt, &env.ledger().timestamp());
        keep_instance(&env);
        Posted { price, timestamp }.publish(&env);
        Ok(())
    }

    /// The last gold price, in Reflector's shape, for
    /// `Asset::Other(symbol_short!("XAU"))`, and `None` for any other asset.
    /// Nobody signs. Its age is the reader's to judge.
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        if asset == Asset::Other(symbol_short!("XAU")) {
            Some(last_of(&env))
        } else {
            None
        }
    }

    /// Always 14. Nobody signs.
    pub fn decimals(_env: Env) -> u32 {
        PRICE_DECIMALS
    }

    /// The one account whose signature a post needs. Nobody signs.
    pub fn keeper(env: Env) -> Address {
        keeper_of(&env)
    }
}
