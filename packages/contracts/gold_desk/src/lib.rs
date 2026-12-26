#![no_std]
//! A stand-in gold seller. Takes test dollars and creates test gold at the
//! gold price read from the Reflector oracle.
//!
//! The desk is the only admin of the test gold, so a sale is the only way
//! test gold comes into being. It has no owner and no way to change its code.
//! One unit of gold is one gram, in 7-decimal units.

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    symbol_short,
    token::{StellarAssetClient, TokenClient},
    unwrap::UnwrapOptimized,
    Address, Env, Symbol,
};

/// The oldest price the desk will sell at, in seconds. Exactly this age is
/// still accepted.
pub const MAX_PRICE_AGE_SECS: u64 = 900;

/// The only price scale the desk accepts. Reflector reports dollars per troy
/// ounce with 14 decimals; any other scale would misprice every gram.
pub const PRICE_DECIMALS: u32 = 14;

/// One troy ounce in gold units: 31.1034768 grams, the international troy
/// ounce fixed in 1959, written with the gold token's 7 decimals.
const TROY_OUNCE: i128 = 311_034_768;

/// One whole dollar in Reflector's price figures: 10^14, from its 14
/// decimals (`PRICE_DECIMALS`, checked against the oracle on every call).
const PRICE_SCALE: i128 = 10_i128.pow(PRICE_DECIMALS);

/// One whole test dollar in token units: 10^7, because every Stellar Asset
/// Contract has 7 decimals.
const TOKEN_SCALE: i128 = 10_000_000;

/// The answer to a price question: how many grams a dollar amount buys, and
/// the oracle price and time that answer used.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    pub grams: i128,
    pub price: i128,
    pub timestamp: u64,
}

/// The three addresses fixed at deploy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub usd: Address,
    pub gold: Address,
    pub oracle: Address,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The dollar amount or the minimum grams is not above zero.
    BadAmount = 101,
    /// The oracle has no gold price.
    NoPrice = 102,
    /// The oracle price is not above zero.
    BadPrice = 103,
    /// The oracle does not report 14 decimals.
    WrongDecimals = 104,
    /// The oracle price is stamped later than the ledger time.
    FuturePrice = 105,
    /// The oracle price is more than 900 seconds old.
    StalePrice = 106,
    /// The sum does not fit in 128 bits.
    TooLarge = 107,
    /// The amount rounds down to no gold at all.
    NoGrams = 108,
    /// The grams are fewer than the buyer's minimum.
    BelowMinimum = 109,
}

/// Where the desk keeps its records. `Config` lives in instance storage.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
}

/// Reflector's asset type, copied from its source (`oracle/src/types.rs`).
/// The desk asks for `Asset::Other(symbol_short!("XAU"))`.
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

/// The two Reflector calls the desk makes, exactly as the deployed oracle
/// declares them. Nothing else of the oracle is trusted or called.
#[contractclient(name = "OracleClient")]
pub trait Oracle {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn decimals(env: Env) -> u32;
}

/// Published once per sale, with the figures the sale used.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sold {
    #[topic]
    pub payer: Address,
    #[topic]
    pub to: Address,
    pub usd: i128,
    pub grams: i128,
    pub price: i128,
    pub timestamp: u64,
}

#[contract]
pub struct GoldDesk;

/// The addresses fixed at deploy. Only the constructor writes them and
/// nothing removes them, so they are always there; if they somehow were not,
/// the call stops rather than guess an address.
fn load_config(env: &Env) -> Config {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .unwrap_optimized()
}

/// The one calculation behind both `quote` and `buy`, so a quote and a sale
/// at the same price can never differ. Checks run in the order the interface
/// promises and `quote` documents.
fn price_usd(env: &Env, oracle: &Address, usd: i128) -> Result<Quote, Error> {
    if usd <= 0 {
        return Err(Error::BadAmount);
    }
    // Read on every call: the oracle's owner can replace its code, and a new
    // scale would misprice every gram from that moment on.
    let feed = OracleClient::new(env, oracle);
    if feed.decimals() != PRICE_DECIMALS {
        return Err(Error::WrongDecimals);
    }
    let latest = feed
        .lastprice(&Asset::Other(symbol_short!("XAU")))
        .ok_or(Error::NoPrice)?;
    if latest.price <= 0 {
        return Err(Error::BadPrice);
    }
    // Both times are seconds. The subtraction fails exactly when the price is
    // stamped later than now, which also catches a feed sending milliseconds.
    let age = env
        .ledger()
        .timestamp()
        .checked_sub(latest.timestamp)
        .ok_or(Error::FuturePrice)?;
    if age > MAX_PRICE_AGE_SECS {
        return Err(Error::StalePrice);
    }

    // The two scales divide exactly (10^14 / 10^7), so dividing them first
    // loses nothing and keeps the product no larger than
    // `usd * 311_034_768 * 10^7`. The division by the price is the only one
    // that rounds, and it comes last and rounds down.
    let scale = PRICE_SCALE
        .checked_div(TOKEN_SCALE)
        .ok_or(Error::TooLarge)?;
    let grams = usd
        .checked_mul(TROY_OUNCE)
        .and_then(|sum| sum.checked_mul(scale))
        .and_then(|sum| sum.checked_div(latest.price))
        .ok_or(Error::TooLarge)?;
    if grams <= 0 {
        return Err(Error::NoGrams);
    }
    Ok(Quote {
        grams,
        price: latest.price,
        timestamp: latest.timestamp,
    })
}

/// The most life one call buys for the contract's own code and instance:
/// just over a day. After months of silence the first buyer back pays for one
/// day and not for all the quiet ones, so coming back never costs more than a
/// normal day does. Anyone can lift the contracts to the longest life at any
/// time, without permission.
pub const TOP_UP_LEDGERS: u32 = 17_281;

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

#[contractimpl]
impl GoldDesk {
    /// Fixes the test dollar, the test gold and the oracle for good. Runs
    /// once, at deploy.
    ///
    /// Nobody signs. The deploy script must then make this contract the
    /// gold's admin with the token's `set_admin`, or every sale fails.
    pub fn __constructor(env: Env, usd: Address, gold: Address, oracle: Address) {
        env.storage()
            .instance()
            .set(&DataKey::Config, &Config { usd, gold, oracle });
        start_instance(&env);
    }

    /// Says how many grams `usd` buys at the oracle's latest gold price,
    /// rounded down: `usd * 311_034_768 * 10^7 / price`.
    ///
    /// Nobody signs. Shares one calculation with `buy`, so a quote and a sale
    /// at the same price give the same grams.
    ///
    /// Refuses, checking in this order: `BadAmount` when `usd` is not above
    /// zero; `WrongDecimals` unless the oracle reports 14 decimals; `NoPrice`
    /// when the oracle has no gold price; `BadPrice` when the price is not
    /// above zero; `FuturePrice` when the price is stamped later than the
    /// ledger time; `StalePrice` when it is more than 900 seconds old;
    /// `TooLarge` when the sum does not fit; `NoGrams` when it rounds down
    /// to zero. Emits nothing.
    pub fn quote(env: Env, usd: i128) -> Result<Quote, Error> {
        price_usd(&env, &load_config(&env).oracle, usd)
    }

    /// Sells gold: takes exactly `usd` test dollars from `payer` into the
    /// desk and creates the quoted grams for `to`. The dollars stay in the
    /// desk.
    ///
    /// Signed by `payer` only; that signature also covers the one dollar
    /// transfer. `to` does not sign.
    ///
    /// Refuses with `BadAmount` when `usd` or `min_grams` is not above zero,
    /// with every refusal of `quote`, and with `BelowMinimum` when the grams
    /// are fewer than `min_grams`. A refused sale moves nothing.
    ///
    /// Emits `Sold { payer, to, usd, grams, price, timestamp }`. Returns the
    /// grams created.
    pub fn buy(
        env: Env,
        payer: Address,
        usd: i128,
        min_grams: i128,
        to: Address,
    ) -> Result<i128, Error> {
        payer.require_auth();
        if min_grams <= 0 {
            return Err(Error::BadAmount);
        }
        let config = load_config(&env);
        let quote = price_usd(&env, &config.oracle, usd)?;
        if quote.grams < min_grams {
            return Err(Error::BelowMinimum);
        }

        let desk = env.current_contract_address();
        TokenClient::new(&env, &config.usd).transfer(&payer, &desk, &usd);
        StellarAssetClient::new(&env, &config.gold).mint(&to, &quote.grams);

        keep_instance(&env);
        Sold {
            payer,
            to,
            usd,
            grams: quote.grams,
            price: quote.price,
            timestamp: quote.timestamp,
        }
        .publish(&env);
        Ok(quote.grams)
    }

    /// Returns the addresses fixed at deploy. Nobody signs.
    pub fn config(env: Env) -> Config {
        load_config(&env)
    }
}
