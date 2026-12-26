#![no_std]
//! Gives a new account 1,000 test dollars, once.
//!
//! The faucet is the only admin of the test dollar, so this is the only way
//! test dollars come into being. It has no owner and no way to change its code.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token::StellarAssetClient,
    unwrap::UnwrapOptimized, Address, Env,
};

/// Test dollars given by one claim: 1,000 dollars in 7-decimal units.
pub const CLAIM_USD: i128 = 1_000 * 10_000_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// This address has claimed before.
    AlreadyClaimed = 201,
}

/// Where the faucet keeps its records. `Config` (the test dollar) lives in
/// instance storage. `Claimed` is persistent, because a claim forgotten by
/// expiry would let the same address claim again.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    Claimed(Address),
}

/// Published once per successful claim.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contract]
pub struct Faucet;

/// The test dollar. Only the constructor writes it and nothing removes it,
/// so it is always there; if it somehow were not, the call stops rather
/// than guess an address.
fn dollar(env: &Env) -> Address {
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
/// just over a day. After months of silence the first visitor back pays for one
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
impl Faucet {
    /// Fixes the test dollar this faucet hands out. Runs once, at deploy.
    ///
    /// Nobody signs. The deploy script must then make this contract the
    /// dollar's admin with the token's `set_admin`, or every claim fails.
    pub fn __constructor(env: Env, usd: Address) {
        env.storage().instance().set(&DataKey::Config, &usd);
        start_instance(&env);
    }

    /// Gives `to` exactly `CLAIM_USD` test dollars, once per address.
    ///
    /// Signed by `to`. When `to` is an account with no dollar line, the
    /// faucet opens one, which the same signature covers and which holds
    /// back 0.5 XLM on the account.
    ///
    /// Refuses with `AlreadyClaimed` when `to` has claimed before.
    /// Emits `Claimed { to, amount }`. Returns the amount given.
    pub fn claim(env: Env, to: Address) -> Result<i128, Error> {
        to.require_auth();
        let key = DataKey::Claimed(to.clone());
        let records = env.storage().persistent();
        if records.has(&key) {
            return Err(Error::AlreadyClaimed);
        }
        records.set(&key, &true);

        let usd = StellarAssetClient::new(&env, &dollar(&env));
        usd.trust(&to);
        usd.mint(&to, &CLAIM_USD);

        let (threshold, max) = renewal(&env);
        records.extend_ttl(&key, threshold, max);
        keep_instance(&env);
        Claimed {
            to,
            amount: CLAIM_USD,
        }
        .publish(&env);
        Ok(CLAIM_USD)
    }

    /// Returns the test dollar's address. Nobody signs.
    pub fn config(env: Env) -> Address {
        dollar(&env)
    }
}
