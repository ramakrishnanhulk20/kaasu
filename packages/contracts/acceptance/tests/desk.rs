//! The gold desk: the price checks, the sum, and what a sale moves.
//!
//! Not covered here: the plan contract buying from the desk (pay.rs), the
//! sum over random and extreme inputs (arithmetic.rs), the real Reflector
//! contract and its admin upgrading it (a testnet check), the order in which
//! two simultaneous faults are reported, and a G account receiving gold
//! without a gold line.

use acceptance::{call_signed, missing_signature, World, LIVE_PRICE, LIVE_ROUND, ONE_DOLLAR};
use gold_desk::{Config, Error, Quote, Sold};
use soroban_sdk::{
    events::Event,
    symbol_short,
    testutils::{AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke},
    Address, IntoVal, Val, Vec,
};

const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;

/// What 100 dollars buys at the live price, worked out by hand:
/// 1_000_000_000 * 311_034_768 * 10^7 = 3_110_347_680_000_000_000_000_000,
/// divided by 357_066_296_420_971_513 is 8_710_840.847..., rounded down.
/// That is 0.871084 g, and 100 / 3,570.66 * 31.1034768 = 0.87108 g agrees.
const HUNDRED_DOLLARS_OF_GOLD: i128 = 8_710_840;

/// 4,000 dollars per troy ounce, 14 decimals.
const HIGHER_PRICE: i128 = 400_000_000_000_000_000;

/// A payer holding the faucet's 1,000 dollars, and a separate receiver.
fn buyer(world: &World) -> (Address, Address) {
    let payer = world.someone();
    world.claim_dollars(&payer);
    (payer, world.someone())
}

/// A quote and a sale of `usd` must both be refused with `error`, and the
/// sale must move no dollars and create no gold.
fn assert_refused(world: &World, usd: i128, error: Error) {
    assert_eq!(
        world.desk().try_quote(&usd),
        Err(Ok(error)),
        "quote of {usd}"
    );

    let (payer, to) = buyer(world);
    let payer_before = world.usd_of(&payer);
    let desk_before = world.usd_of(&world.desk);
    let sale = world.desk().mock_all_auths().try_buy(&payer, &usd, &1, &to);
    assert_eq!(sale, Err(Ok(error)), "sale of {usd}");
    assert_eq!(world.usd_of(&payer), payer_before);
    assert_eq!(world.usd_of(&world.desk), desk_before);
    assert_eq!(world.gold_of(&to), 0);
}

fn quote_of(world: &World, usd: i128) -> Quote {
    world.desk().quote(&usd)
}

// C15
#[test]
fn hundred_dollars_buys_the_hand_worked_grams_at_the_live_price() {
    let world = World::new();
    assert_eq!(
        quote_of(&world, HUNDRED_DOLLARS),
        Quote {
            grams: HUNDRED_DOLLARS_OF_GOLD,
            price: LIVE_PRICE,
            timestamp: LIVE_ROUND,
        }
    );
}

// C9, C15
#[test]
fn grams_are_rounded_down_never_to_the_nearest_unit() {
    let world = World::new();
    // The worked example's exact value ends in .847, so rounding to the
    // nearest unit would give 8_710_841.
    assert_eq!(quote_of(&world, HUNDRED_DOLLARS).grams, 8_710_840);

    // At 311_034_768 * 10^7, one dollar buys exactly one gram, so 100 dollars
    // buy exactly 1_000_000_000 units, with nothing to round.
    let one_gram_per_dollar: i128 = 3_110_347_680_000_000;
    world.oracle().set_price(&one_gram_per_dollar, &world.now());
    assert_eq!(quote_of(&world, HUNDRED_DOLLARS).grams, 1_000_000_000);

    // One unit dearer and the exact value is 999_999_999.67..., so the
    // answer drops to 999_999_999.
    world
        .oracle()
        .set_price(&(one_gram_per_dollar + 1), &world.now());
    assert_eq!(quote_of(&world, HUNDRED_DOLLARS).grams, 999_999_999);
}

// C9
#[test]
fn amounts_of_minus_one_zero_and_the_largest_number_are_refused() {
    let world = World::new();
    assert_refused(&world, -1, Error::BadAmount);
    assert_refused(&world, 0, Error::BadAmount);
    // usd * 311_034_768 * 10^7 does not fit in 128 bits.
    assert_refused(&world, i128::MAX, Error::TooLarge);

    let (payer, to) = buyer(&world);
    for min_grams in [-1, 0] {
        let sale = world
            .desk()
            .mock_all_auths()
            .try_buy(&payer, &HUNDRED_DOLLARS, &min_grams, &to);
        assert_eq!(sale, Err(Ok(Error::BadAmount)), "min_grams {min_grams}");
    }
    assert_eq!(world.usd_of(&payer), 1_000 * ONE_DOLLAR);
    assert_eq!(world.gold_of(&to), 0);
}

// C9
#[test]
fn an_amount_too_small_to_buy_one_unit_is_refused() {
    let world = World::new();
    // 114 * 3_110_347_680_000_000 = 354_579_635_520_000_000, below the price.
    assert_refused(&world, 114, Error::NoGrams);
    assert_refused(&world, 1, Error::NoGrams);
    // 115 * 3_110_347_680_000_000 = 357_689_983_200_000_000, just above it.
    assert_eq!(quote_of(&world, 115).grams, 1);
}

// C15
#[test]
fn a_missing_price_is_refused() {
    let world = World::new();
    world.oracle().clear_price();
    assert_refused(&world, HUNDRED_DOLLARS, Error::NoPrice);
}

// C15
#[test]
fn a_price_of_zero_or_below_is_refused() {
    let world = World::new();
    for price in [0, -1, i128::MIN] {
        world.oracle().set_price(&price, &world.now());
        assert_refused(&world, HUNDRED_DOLLARS, Error::BadPrice);
    }
}

// C15
#[test]
fn a_feed_with_other_decimals_is_refused() {
    let world = World::new();
    for decimals in [0, 7, 13, 15, 18] {
        world.oracle().set_decimals(&decimals);
        assert_refused(&world, HUNDRED_DOLLARS, Error::WrongDecimals);
    }
    world.oracle().set_decimals(&14);
    assert_eq!(
        quote_of(&world, HUNDRED_DOLLARS).grams,
        HUNDRED_DOLLARS_OF_GOLD
    );
}

// C15
#[test]
fn a_price_900_seconds_old_is_accepted_and_901_is_refused() {
    let world = World::new();
    let now = world.now();

    world.oracle().set_price(&LIVE_PRICE, &(now - 900));
    let quote = quote_of(&world, HUNDRED_DOLLARS);
    assert_eq!(quote.timestamp, now - 900);
    assert_eq!(quote.grams, HUNDRED_DOLLARS_OF_GOLD);

    world.oracle().set_price(&LIVE_PRICE, &(now - 901));
    assert_refused(&world, HUNDRED_DOLLARS, Error::StalePrice);
}

// C15
#[test]
fn a_price_stamped_one_second_ahead_is_refused() {
    let world = World::new();
    let now = world.now();

    world.oracle().set_price(&LIVE_PRICE, &(now + 1));
    assert_refused(&world, HUNDRED_DOLLARS, Error::FuturePrice);

    world.oracle().set_price(&LIVE_PRICE, &now);
    assert_eq!(quote_of(&world, HUNDRED_DOLLARS).timestamp, now);
}

// C15
#[test]
fn a_price_stamped_in_milliseconds_is_refused() {
    let world = World::new();
    // Read as seconds, a time in milliseconds lies about 57,000 years ahead.
    world.oracle().set_price(&LIVE_PRICE, &(world.now() * 1000));
    assert_refused(&world, HUNDRED_DOLLARS, Error::FuturePrice);
}

// C15
#[test]
fn a_quote_and_a_sale_give_the_same_grams() {
    let world = World::new();
    let (payer, to) = buyer(&world);
    for price in [LIVE_PRICE, HIGHER_PRICE] {
        world.oracle().set_price(&price, &world.now());
        for usd in [130, ONE_DOLLAR, HUNDRED_DOLLARS, 3_333_333_333] {
            let quoted = quote_of(&world, usd);
            assert_eq!(quoted.price, price);
            let sold = world.desk().mock_all_auths().buy(&payer, &usd, &1, &to);
            assert_eq!(sold, quoted.grams, "{usd} at {price}");
        }
    }
}

// C16
#[test]
fn a_sale_takes_exactly_the_dollars_and_creates_exactly_the_grams() {
    let world = World::new();
    let env = &world.env;
    let (payer, to) = buyer(&world);

    let grams = world
        .desk()
        .mock_all_auths()
        .buy(&payer, &HUNDRED_DOLLARS, &1, &to);
    let sold = Sold {
        payer: payer.clone(),
        to: to.clone(),
        usd: HUNDRED_DOLLARS,
        grams: HUNDRED_DOLLARS_OF_GOLD,
        price: LIVE_PRICE,
        timestamp: LIVE_ROUND,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.desk),
        [sold.to_xdr(env, &world.desk)]
    );

    assert_eq!(grams, HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.usd_of(&payer), 900 * ONE_DOLLAR);
    assert_eq!(world.usd_of(&world.desk), HUNDRED_DOLLARS);
    assert_eq!(world.usd_of(&to), 0);
    assert_eq!(world.gold_of(&to), HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.gold_of(&payer), 0);
    assert_eq!(world.gold_of(&world.desk), 0);
}

// C9, C16
#[test]
fn a_minimum_equal_to_the_grams_is_accepted_and_one_more_is_refused() {
    let world = World::new();
    let (payer, to) = buyer(&world);

    let refused = world.desk().mock_all_auths().try_buy(
        &payer,
        &HUNDRED_DOLLARS,
        &(HUNDRED_DOLLARS_OF_GOLD + 1),
        &to,
    );
    assert_eq!(refused, Err(Ok(Error::BelowMinimum)));
    assert_eq!(world.usd_of(&payer), 1_000 * ONE_DOLLAR);
    assert_eq!(world.usd_of(&world.desk), 0);
    assert_eq!(world.gold_of(&to), 0);

    let grams =
        world
            .desk()
            .mock_all_auths()
            .buy(&payer, &HUNDRED_DOLLARS, &HUNDRED_DOLLARS_OF_GOLD, &to);
    assert_eq!(grams, HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.usd_of(&payer), 900 * ONE_DOLLAR);
}

// C16
#[test]
fn only_the_payer_signs_a_sale_and_the_payer_must_sign() {
    let world = World::new();
    let env = &world.env;
    let (payer, to) = buyer(&world);

    let buy_args: Vec<Val> = (payer.clone(), HUNDRED_DOLLARS, 1_i128, to.clone()).into_val(env);
    let transfer_args: Vec<Val> =
        (payer.clone(), world.desk.clone(), HUNDRED_DOLLARS).into_val(env);
    let transfer = [MockAuthInvoke {
        contract: &world.usd,
        fn_name: "transfer",
        args: transfer_args.clone(),
        sub_invokes: &[],
    }];
    let buy = MockAuthInvoke {
        contract: &world.desk,
        fn_name: "buy",
        args: buy_args.clone(),
        sub_invokes: &transfer,
    };

    let unsigned = call_signed::<i128>(env, &world.desk, "buy", buy_args.clone(), &[]);
    assert_eq!(unsigned, Err(missing_signature()));
    let by_receiver = call_signed::<i128>(
        env,
        &world.desk,
        "buy",
        buy_args.clone(),
        &[MockAuth {
            address: &to,
            invoke: &buy,
        }],
    );
    assert_eq!(by_receiver, Err(missing_signature()));
    assert_eq!(world.usd_of(&payer), 1_000 * ONE_DOLLAR);
    assert_eq!(world.gold_of(&to), 0);

    let by_payer = call_signed::<i128>(
        env,
        &world.desk,
        "buy",
        buy_args.clone(),
        &[MockAuth {
            address: &payer,
            invoke: &buy,
        }],
    );
    assert_eq!(
        env.auths(),
        [(
            payer.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    world.desk.clone(),
                    symbol_short!("buy"),
                    buy_args,
                )),
                sub_invocations: vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        world.usd.clone(),
                        symbol_short!("transfer"),
                        transfer_args,
                    )),
                    sub_invocations: vec![],
                }],
            },
        )]
    );
    assert_eq!(by_payer, Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(world.gold_of(&to), HUNDRED_DOLLARS_OF_GOLD);
}

// No section C invariant: the interface's config read.
#[test]
fn config_reports_the_addresses_fixed_at_deploy() {
    let world = World::new();
    assert_eq!(
        world.desk().config(),
        Config {
            usd: world.usd.clone(),
            gold: world.gold.clone(),
            oracle: world.oracle.clone(),
        }
    );
}
