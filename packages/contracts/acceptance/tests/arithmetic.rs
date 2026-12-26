//! The desk's sum over random realistic and extreme inputs, checked against
//! a reference written with big integers instead of 128-bit arithmetic.
//!
//! Not covered here: the price checks (desk.rs) and the tokens a sale moves.
//! These cases only ask for a quote, which shares the sale's calculation.
//! Proptest picks fresh inputs on every run; a failure prints the smallest
//! input that still fails.

use acceptance::{World, ONE_DOLLAR};
use gold_desk::{Error, Quote};
use num_bigint::BigInt;
use proptest::{
    prelude::*,
    test_runner::{Config, TestCaseError, TestRunner},
};

/// usd * 311_034_768 * 10^7 overflows 128 bits above this amount, so the
/// desk may refuse with `TooLarge` only above it.
const LARGEST_SAFE_USD: i128 = 54_701_660_703_239_848_649_874;

/// The exact value of the grams, times the price: usd dollars at `price`
/// dollars per troy ounce of 31.1034768 grams, scaled to 7 decimals.
fn grams_times_price(usd: i128) -> BigInt {
    BigInt::from(usd) * BigInt::from(311_034_768_u64) * BigInt::from(10_u64).pow(7)
}

fn check(world: &World, usd: i128, price: i128) -> Result<(), TestCaseError> {
    let now = world.now();
    world.oracle().set_price(&price, &now);
    let outcome: Result<Quote, Error> = match world.desk().try_quote(&usd) {
        Ok(Ok(quote)) => Ok(quote),
        Err(Ok(error)) => Err(error),
        crash => {
            return Err(TestCaseError::fail(format!(
                "the desk crashed on usd {usd}, price {price}: {crash:?}"
            )))
        }
    };

    if usd <= 0 {
        prop_assert_eq!(outcome, Err(Error::BadAmount));
        return Ok(());
    }
    if price <= 0 {
        prop_assert_eq!(outcome, Err(Error::BadPrice));
        return Ok(());
    }

    let exact = grams_times_price(usd);
    let price_big = BigInt::from(price);
    let fits = exact <= BigInt::from(i128::MAX);
    match outcome {
        Ok(quote) => {
            let grams = BigInt::from(quote.grams);
            prop_assert!(quote.grams > 0, "a quote of no grams must be refused");
            prop_assert!(
                &grams * &price_big <= exact,
                "{} grams exceed the exact value",
                quote.grams
            );
            prop_assert!(
                (&grams + 1) * &price_big > exact,
                "{} grams fall a full unit or more short",
                quote.grams
            );
            prop_assert_eq!(quote.price, price);
            prop_assert_eq!(quote.timestamp, now);
        }
        Err(Error::NoGrams) => {
            prop_assert!(exact < price_big, "refused, but buys at least one unit")
        }
        Err(Error::TooLarge) => prop_assert!(!fits, "refused as too large, but the sum fits"),
        Err(other) => prop_assert!(false, "unexpected refusal {other:?}"),
    }
    Ok(())
}

fn run(cases: u32, inputs: impl Strategy<Value = (i128, i128)>) {
    let world = World::new();
    let mut runner = TestRunner::new(Config {
        cases,
        failure_persistence: None,
        ..Config::default()
    });
    runner
        .run(&inputs, |(usd, price)| check(&world, usd, price))
        .unwrap();
}

fn any_or_edge() -> impl Strategy<Value = i128> {
    prop_oneof![
        Just(i128::MIN),
        Just(-1),
        Just(0),
        Just(1),
        Just(i128::MAX),
        any::<i128>(),
    ]
}

// C9, C15
#[test]
fn grams_match_the_exact_value_rounded_down_at_realistic_prices() {
    // One unit up to 10 million dollars, at 100 to 1,000,000 dollars per ounce.
    let usd = 1..=10_000_000 * ONE_DOLLAR;
    let price = 10_000_000_000_000_000_i128..=100_000_000_000_000_000_000;
    run(1_000, (usd, price));
}

// C9
#[test]
fn extreme_amounts_and_prices_are_refused_or_exact_and_never_crash() {
    run(1_000, (any_or_edge(), any_or_edge()));
}

// C9
#[test]
fn amounts_at_the_edge_of_overflow_are_refused_or_exact_and_never_crash() {
    let largest = BigInt::from(i128::MAX);
    assert!(grams_times_price(LARGEST_SAFE_USD) <= largest);
    assert!(grams_times_price(LARGEST_SAFE_USD + 1) > largest);

    let usd = LARGEST_SAFE_USD - 1_000..=LARGEST_SAFE_USD + 1_000;
    let price = prop_oneof![1_i128..=1_000, 1_i128..=i128::MAX];
    run(500, (usd, price));
}
