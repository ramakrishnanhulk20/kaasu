//! The most a plan can hold. A Stellar account can receive no more than the
//! largest 64-bit number of units of any token, so a plan above that could
//! never be paid out to one. No honest price comes near it; a broken oracle
//! could.
//!
//! Not covered here: an account that already holds gold and has too little
//! room left for the rest. It has to move some of it first.

use acceptance::{terms, World, ONE_DOLLAR, ROUND_SECS};
use plan::{Error, MAX_PAYOUT};
use soroban_sdk::{token::StellarAssetClient, Address};

const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;

/// 0.000000004 dollars an ounce. Above zero, so the desk sells at it.
const BROKEN_PRICE: i128 = 400_000;

/// 1_000_000_000 * 311_034_768 * 10^7 / 400_000.
const GRAMS_AT_BROKEN_PRICE: i128 = 7_775_869_200_000_000_000;

fn world_with_broken_price() -> World {
    let world = World::new();
    let now = world.now();
    world
        .oracle()
        .set_price(&BROKEN_PRICE, &(now - now % ROUND_SECS));
    world
}

fn plan_with_bonus(world: &World, family: &Address, bonus: i128) -> u32 {
    let shop = world.shop_with_pool(bonus);
    world.open_plan(family, &shop, &terms(HUNDRED_DOLLARS, 2, 60, bonus))
}

#[test]
fn the_limit_is_what_one_account_can_receive() {
    assert_eq!(MAX_PAYOUT, i128::from(i64::MAX));
}

// C24
#[test]
fn savings_and_bonus_together_can_reach_the_limit_and_not_one_unit_more() {
    let world = world_with_broken_price();
    let room = MAX_PAYOUT - GRAMS_AT_BROKEN_PRICE;

    let fits = world.someone();
    world.claim_dollars(&fits);
    let id = plan_with_bonus(&world, &fits, room);
    assert_eq!(world.pay(&fits, id), Ok(GRAMS_AT_BROKEN_PRICE));

    let too_much = world.someone();
    world.claim_dollars(&too_much);
    let id = plan_with_bonus(&world, &too_much, room + 1);
    let holders = [&too_much, &world.plan];
    world.assert_refused(&holders, Error::TooMuchGold, || world.pay(&too_much, id));
    assert_eq!(world.usd_of(&too_much), 1_000 * ONE_DOLLAR);
}

// C11, C24
#[test]
fn a_second_payment_past_the_limit_is_refused_and_the_first_still_goes_home() {
    let world = world_with_broken_price();
    let account = world.new_account();
    world.faucet().mock_all_auths().claim(&account);
    let id = world.open_plan(
        &account,
        &world.someone(),
        &terms(HUNDRED_DOLLARS, 2, 60, 0),
    );
    assert_eq!(world.pay(&account, id), Ok(GRAMS_AT_BROKEN_PRICE));

    let now = world.now() + 60;
    world.move_to(now);
    world
        .oracle()
        .set_price(&BROKEN_PRICE, &(now - now % ROUND_SECS));
    assert_eq!(world.pay(&account, id), Err(Error::TooMuchGold));

    assert_eq!(world.leave(&account, id), Ok(GRAMS_AT_BROKEN_PRICE));
    assert_eq!(
        world.gold_line(&account).map(i128::from),
        Some(GRAMS_AT_BROKEN_PRICE)
    );
}

// C8, C24
#[test]
fn a_bonus_no_account_could_receive_is_refused_at_the_start() {
    let world = World::new();
    let family = world.someone();
    let shop = world.shop_with_pool(MAX_PAYOUT + 1);
    let with_bonus = |bonus| terms(HUNDRED_DOLLARS, 2, 60, bonus);
    let join = |bonus| {
        world
            .plan()
            .mock_all_auths()
            .try_join(&family, &shop, &with_bonus(bonus))
    };
    assert_eq!(join(MAX_PAYOUT + 1), Err(Ok(Error::BadTerms)));
    assert_eq!(join(MAX_PAYOUT), Ok(Ok(1)));
}

// C24
#[test]
fn an_account_receives_a_plan_filled_to_the_limit_after_a_missed_knock() {
    let world = world_with_broken_price();
    let start = world.now();
    let room = MAX_PAYOUT - GRAMS_AT_BROKEN_PRICE;
    let account = world.new_account();
    world.faucet().mock_all_auths().claim(&account);
    let shop = world.shop_with_pool(room);
    let id = world.open_plan(&account, &shop, &terms(HUNDRED_DOLLARS, 1, 60, room));
    assert_eq!(world.pay(&account, id), Ok(GRAMS_AT_BROKEN_PRICE));

    world.set_clock(start + 60);
    assert!(world.knock(&account, id).is_ok());
    world.set_clock(start + 90);
    assert_eq!(world.claim_missed(&account, id), Ok(MAX_PAYOUT));
    assert_eq!(world.gold_line(&account), Some(i64::MAX));
}

// C24
#[test]
fn a_shop_account_receives_a_plan_filled_to_the_limit_at_the_counter() {
    let world = world_with_broken_price();
    let room = MAX_PAYOUT - GRAMS_AT_BROKEN_PRICE;
    let shop = world.new_account();
    StellarAssetClient::new(&world.env, &world.gold)
        .mock_all_auths()
        .trust(&shop);
    world.mint_gold(&shop, room);
    world.plan().mock_all_auths().fund_pool(&shop, &room);
    let family = world.someone();
    world.claim_dollars(&family);
    let id = world.open_plan(&family, &shop, &terms(HUNDRED_DOLLARS, 1, 60, room));
    assert_eq!(world.pay(&family, id), Ok(GRAMS_AT_BROKEN_PRICE));

    assert_eq!(world.collect(&family, id, MAX_PAYOUT), Ok(MAX_PAYOUT));
    assert_eq!(world.gold_line(&shop), Some(i64::MAX));
}
