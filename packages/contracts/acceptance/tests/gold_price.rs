//! The gold price contract: the live network's gold price, copied to the
//! test network by one keeper, within bounds, and read by the real desk.
//!
//! Not covered here: reading the live network and posting from our server
//! (the client tests and the live scripts), the list of functions in the
//! built file (checked on the wasm at build time), what a stolen keeper key
//! can do to the other contracts (a live script), and the order in which two
//! faults in one post are reported.

use std::panic::{catch_unwind, AssertUnwindSafe};

use acceptance::{
    call_signed, missing_signature, World, LIVE_PRICE, LIVE_ROUND, ONE_DOLLAR, RENEW_AFTER_LEDGERS,
    START_TIME, TOP_UP_LEDGERS,
};
use gold_desk::{GoldDeskClient, Sold};
use gold_price::{Asset, Error, GoldPrice, GoldPriceClient, Posted, PriceData};
use soroban_sdk::{
    events::Event,
    symbol_short,
    testutils::Ledger as _,
    testutils::{AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke},
    token::StellarAssetClient,
    xdr, Address, Error as Raw, IntoVal, Symbol, Val, Vec,
};

const INSTANCE: xdr::ScVal = xdr::ScVal::LedgerKeyContractInstance;
const DAY_SECS: u64 = 86_400;
const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;

/// What 100 dollars buys at the live price, worked out in desk.rs.
const HUNDRED_DOLLARS_OF_GOLD: i128 = 8_710_840;

/// A tenth of the live price, rounded down: 35_706_629_642_097_151.3.
const TENTH: i128 = 35_706_629_642_097_151;

/// The live price 5 percent higher: 357_066_296_420_971_513 plus
/// 17_853_314_821_048_575.
const FIVE_PERCENT_UP: i128 = 374_919_611_242_020_088;

/// 3_110_347_680_000_000_000_000_000 / 374_919_611_242_020_088 is
/// 8_296_038.9..., rounded down.
const HUNDRED_DOLLARS_FIVE_PERCENT_UP: i128 = 8_296_038;

/// The test world with our price contract deployed the way the deploy
/// script does it: one keeper, the first price read from the live feed.
struct Feed {
    world: World,
    keeper: Address,
    price: Address,
}

impl Feed {
    fn new() -> Self {
        Self::starting_at(LIVE_PRICE)
    }

    fn starting_at(first: i128) -> Self {
        let world = World::new();
        let keeper = world.someone();
        let price = world
            .env
            .register(GoldPrice, (keeper.clone(), first, LIVE_ROUND));
        Feed {
            world,
            keeper,
            price,
        }
    }

    fn client(&self) -> GoldPriceClient<'_> {
        GoldPriceClient::new(&self.world.env, &self.price)
    }

    fn last(&self) -> Option<PriceData> {
        self.client().lastprice(&gold())
    }

    /// Posts with the keeper's signature and nobody else's. A refusal must
    /// leave the price as it was.
    fn post(&self, price: i128, timestamp: u64) -> Result<(), Error> {
        let before = self.last();
        let outcome = self
            .client()
            .mock_auths(&[MockAuth {
                address: &self.keeper,
                invoke: &MockAuthInvoke {
                    contract: &self.price,
                    fn_name: "post",
                    args: (price, timestamp).into_val(&self.world.env),
                    sub_invokes: &[],
                },
            }])
            .try_post(&price, &timestamp);
        match outcome {
            Ok(Ok(())) => Ok(()),
            Err(Ok(error)) => {
                assert_eq!(self.last(), before, "a refused post changed the price");
                Err(error)
            }
            other => panic!("the post neither went through nor was refused: {other:?}"),
        }
    }

    /// A real gold desk that reads this contract and may create gold.
    fn desk(&self) -> Address {
        let world = &self.world;
        let desk = world.env.register(
            gold_desk::GoldDesk,
            (world.usd.clone(), world.gold.clone(), self.price.clone()),
        );
        StellarAssetClient::new(&world.env, &world.gold)
            .mock_all_auths()
            .set_admin(&desk);
        desk
    }
}

fn gold() -> Asset {
    Asset::Other(symbol_short!("XAU"))
}

fn record(price: i128, timestamp: u64) -> Option<PriceData> {
    Some(PriceData { price, timestamp })
}

/// Deploys the contract in a fresh world, the clock 127 seconds after the
/// live round, and returns the contract's own refusal number when the
/// constructor refuses.
fn construct(price: i128, timestamp: u64) -> Result<(), u32> {
    let world = World::new();
    let keeper = world.someone();
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        world.env.register(GoldPrice, (keeper, price, timestamp));
    }));
    let Err(payload) = outcome else {
        return Ok(());
    };
    let text = payload
        .downcast_ref::<String>()
        .cloned()
        .or_else(|| payload.downcast_ref::<&str>().map(|text| text.to_string()))
        .unwrap_or_default();
    let code = text
        .split("Error(Contract, #")
        .nth(1)
        .and_then(|rest| rest.split(')').next())
        .and_then(|digits| digits.parse().ok());
    Err(code.unwrap_or_else(|| panic!("the constructor failed without a refusal: {text}")))
}

// C15
#[test]
fn the_constructor_keeps_the_keeper_and_the_first_price_in_14_decimals() {
    let feed = Feed::new();
    let client = feed.client();
    assert_eq!(client.keeper(), feed.keeper);
    assert_eq!(client.decimals(), 14);
    assert_eq!(client.decimals(), gold_desk::PRICE_DECIMALS);
    assert_eq!(feed.last(), record(LIVE_PRICE, LIVE_ROUND));
}

// C15
#[test]
fn the_constructor_refuses_a_price_of_zero_or_below_and_takes_one() {
    for price in [0, -1, i128::MIN] {
        assert_eq!(construct(price, LIVE_ROUND), Err(401), "price {price}");
    }
    assert_eq!(construct(1, LIVE_ROUND), Ok(()));
    assert_eq!(construct(i128::MAX, LIVE_ROUND), Ok(()));
}

// C15
#[test]
fn the_constructor_refuses_a_time_ahead_or_more_than_900_seconds_old() {
    let now = LIVE_ROUND + 127;
    assert_eq!(construct(LIVE_PRICE, now + 1), Err(402));
    assert_eq!(construct(LIVE_PRICE, now * 1000), Err(402));
    assert_eq!(construct(LIVE_PRICE, now), Ok(()));
    assert_eq!(construct(LIVE_PRICE, now - 900), Ok(()));
    assert_eq!(construct(LIVE_PRICE, now - 901), Err(403));
    assert_eq!(construct(LIVE_PRICE, 0), Err(403));
}

// C15
#[test]
fn lastprice_answers_only_for_gold() {
    let feed = Feed::new();
    let world = &feed.world;
    let others = [
        Asset::Other(symbol_short!("EUR")),
        Asset::Other(symbol_short!("USD")),
        Asset::Other(symbol_short!("XAG")),
        Asset::Other(symbol_short!("xau")),
        Asset::Other(symbol_short!("XAU2")),
        Asset::Stellar(world.gold.clone()),
        Asset::Stellar(feed.price.clone()),
    ];
    for asset in others {
        assert_eq!(feed.client().lastprice(&asset), None, "{asset:?}");
    }
    assert_eq!(
        feed.client().lastprice(&gold()),
        record(LIVE_PRICE, LIVE_ROUND)
    );
}

// C15
#[test]
fn only_the_keeper_can_post_and_its_signature_covers_the_post_alone() {
    let feed = Feed::new();
    let world = &feed.world;
    let env = &world.env;
    world.set_clock(LIVE_ROUND + 600);
    let args: Vec<Val> = (FIVE_PERCENT_UP, LIVE_ROUND + 300).into_val(env);
    let invoke = MockAuthInvoke {
        contract: &feed.price,
        fn_name: "post",
        args: args.clone(),
        sub_invokes: &[],
    };
    let signed_by = |who: &Address| {
        call_signed::<()>(
            env,
            &feed.price,
            "post",
            args.clone(),
            &[MockAuth {
                address: who,
                invoke: &invoke,
            }],
        )
    };

    let unsigned = call_signed::<()>(env, &feed.price, "post", args.clone(), &[]);
    assert_eq!(unsigned, Err(missing_signature()));
    for stranger in [world.someone(), world.deployer.clone(), world.desk.clone()] {
        assert_eq!(signed_by(&stranger), Err(missing_signature()));
    }
    assert_eq!(feed.last(), record(LIVE_PRICE, LIVE_ROUND));

    let by_keeper = signed_by(&feed.keeper);
    assert_eq!(
        env.auths(),
        [(
            feed.keeper.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    feed.price.clone(),
                    symbol_short!("post"),
                    args,
                )),
                sub_invocations: vec![],
            },
        )]
    );
    assert_eq!(by_keeper, Ok(()));
    assert_eq!(feed.last(), record(FIVE_PERCENT_UP, LIVE_ROUND + 300));
}

// C15
#[test]
fn a_post_of_zero_or_below_is_refused() {
    let feed = Feed::new();
    feed.world.set_clock(LIVE_ROUND + 600);
    for price in [0, -1, i128::MIN] {
        assert_eq!(
            feed.post(price, LIVE_ROUND + 300),
            Err(Error::BadPrice),
            "{price}"
        );
    }
    assert_eq!(feed.post(LIVE_PRICE, LIVE_ROUND + 300), Ok(()));
}

// C15
#[test]
fn a_post_stamped_one_second_ahead_is_refused_and_now_is_accepted() {
    let feed = Feed::new();
    feed.world.set_clock(LIVE_ROUND + 600);
    let now = feed.world.now();
    for ahead in [now + 1, now * 1000, u64::MAX] {
        assert_eq!(
            feed.post(LIVE_PRICE, ahead),
            Err(Error::FuturePrice),
            "{ahead}"
        );
    }
    assert_eq!(feed.post(LIVE_PRICE, now), Ok(()));
    assert_eq!(feed.last(), record(LIVE_PRICE, now));
}

// C15
#[test]
fn a_post_900_seconds_old_is_accepted_and_901_is_refused() {
    let feed = Feed::new();
    feed.world.set_clock(LIVE_ROUND + 1_500);
    assert_eq!(
        feed.post(LIVE_PRICE, LIVE_ROUND + 599),
        Err(Error::OldPrice)
    );
    assert_eq!(feed.post(LIVE_PRICE, 0), Err(Error::OldPrice));
    assert_eq!(feed.post(LIVE_PRICE, LIVE_ROUND + 600), Ok(()));
}

// C15
#[test]
fn a_post_240_seconds_after_the_last_is_accepted_and_239_is_refused() {
    let feed = Feed::new();
    feed.world.set_clock(LIVE_ROUND + 600);
    for timestamp in [LIVE_ROUND + 239, LIVE_ROUND, LIVE_ROUND - 1] {
        assert_eq!(
            feed.post(LIVE_PRICE, timestamp),
            Err(Error::NotNewer),
            "{timestamp}"
        );
    }
    assert_eq!(feed.post(LIVE_PRICE, LIVE_ROUND + 240), Ok(()));
    assert_eq!(
        feed.post(LIVE_PRICE, LIVE_ROUND + 479),
        Err(Error::NotNewer)
    );
    feed.world.set_clock(LIVE_ROUND + 840);
    assert_eq!(feed.post(LIVE_PRICE, LIVE_ROUND + 480), Ok(()));
}

// C15
#[test]
fn a_rise_or_fall_of_a_tenth_is_accepted_and_one_unit_more_is_refused() {
    let feed = Feed::new();
    assert_eq!(TENTH, LIVE_PRICE / 10);
    feed.world.set_clock(LIVE_ROUND + 400);
    assert_eq!(
        feed.post(LIVE_PRICE + TENTH + 1, LIVE_ROUND + 240),
        Err(Error::TooFar)
    );
    assert_eq!(feed.post(LIVE_PRICE + TENTH, LIVE_ROUND + 240), Ok(()));

    // A fall is measured from the price just posted.
    let up = LIVE_PRICE + TENTH;
    feed.world.set_clock(LIVE_ROUND + 640);
    assert_eq!(
        feed.post(up - up / 10 - 1, LIVE_ROUND + 480),
        Err(Error::TooFar)
    );
    assert_eq!(feed.post(up - up / 10, LIVE_ROUND + 480), Ok(()));
    assert_eq!(feed.last(), record(up - up / 10, LIVE_ROUND + 480));
}

// C15
#[test]
fn any_jump_is_taken_only_more_than_a_day_after_the_last_price() {
    let feed = Feed::new();
    feed.world.set_clock(LIVE_ROUND + DAY_SECS + 300);
    for price in [
        LIVE_PRICE * 2,
        LIVE_PRICE + TENTH + 1,
        LIVE_PRICE - TENTH - 1,
    ] {
        assert_eq!(
            feed.post(price, LIVE_ROUND + DAY_SECS),
            Err(Error::TooFar),
            "{price}"
        );
    }
    assert_eq!(feed.post(LIVE_PRICE * 2, LIVE_ROUND + DAY_SECS + 1), Ok(()));
    assert_eq!(
        feed.last(),
        record(LIVE_PRICE * 2, LIVE_ROUND + DAY_SECS + 1)
    );
}

// C15
#[test]
fn a_second_post_in_the_same_ledger_is_refused_whatever_its_stamp() {
    let feed = Feed::new();
    feed.world.set_clock(LIVE_ROUND + 600);
    let now = feed.world.now();
    assert_eq!(feed.post(FIVE_PERCENT_UP, now - 300), Ok(()));
    assert_eq!(feed.post(LIVE_PRICE, now - 300), Err(Error::NotNewer));
    assert_eq!(feed.post(LIVE_PRICE, now - 60), Err(Error::TooSoon));
    assert_eq!(feed.post(FIVE_PERCENT_UP, now), Err(Error::TooSoon));
    assert_eq!(feed.post(LIVE_PRICE, now + 240), Err(Error::FuturePrice));
    assert_eq!(feed.last(), record(FIVE_PERCENT_UP, now - 300));
}

// C25
#[test]
fn a_post_239_seconds_of_ledger_time_after_the_deploy_is_refused_and_240_is_taken() {
    let feed = Feed::new();
    feed.world.set_clock(START_TIME + 239);
    assert_eq!(feed.post(LIVE_PRICE, LIVE_ROUND + 300), Err(Error::TooSoon));
    feed.world.set_clock(START_TIME + 240);
    assert_eq!(feed.post(LIVE_PRICE, LIVE_ROUND + 300), Ok(()));
}

// C25
#[test]
fn a_post_239_seconds_of_ledger_time_after_the_last_post_is_refused_and_240_is_taken() {
    let feed = Feed::new();
    let posted_at = LIVE_ROUND + 1_000;
    feed.world.set_clock(posted_at);
    assert_eq!(feed.post(LIVE_PRICE, posted_at - 600), Ok(()));

    feed.world.set_clock(posted_at + 239);
    assert_eq!(feed.post(LIVE_PRICE, posted_at - 300), Err(Error::TooSoon));
    // Checked after NotNewer and before TooFar.
    assert_eq!(feed.post(LIVE_PRICE, posted_at - 601), Err(Error::NotNewer));
    assert_eq!(
        feed.post(LIVE_PRICE * 2, posted_at - 300),
        Err(Error::TooSoon)
    );

    feed.world.set_clock(posted_at + 240);
    assert_eq!(
        feed.post(LIVE_PRICE * 2, posted_at - 300),
        Err(Error::TooFar)
    );
    assert_eq!(feed.post(LIVE_PRICE, posted_at - 300), Ok(()));
    assert_eq!(feed.last(), record(LIVE_PRICE, posted_at - 300));
}

// C25
#[test]
fn after_a_silence_four_posts_in_one_ledger_move_the_price_once() {
    let feed = Feed::new();
    feed.world.set_clock(START_TIME + 1_140);
    let now = feed.world.now();
    let mut price = LIVE_PRICE;
    let mut outcomes = std::vec::Vec::new();
    for back in [900, 660, 420, 180] {
        price += price / 10;
        outcomes.push(feed.post(price, now - back));
    }
    assert_eq!(
        outcomes,
        [
            Ok(()),
            Err(Error::TooSoon),
            Err(Error::TooSoon),
            Err(Error::TooSoon)
        ]
    );
    assert_eq!(feed.last(), record(LIVE_PRICE + TENTH, now - 900));
}

// C9, C25
#[test]
fn the_largest_clock_value_is_handled_without_overflow() {
    let feed = Feed::new();
    feed.world
        .env
        .ledger()
        .with_mut(|ledger| ledger.timestamp = u64::MAX);
    assert_eq!(feed.post(LIVE_PRICE, u64::MAX - 600), Ok(()));
    assert_eq!(feed.post(LIVE_PRICE, u64::MAX - 300), Err(Error::TooSoon));
    assert_eq!(feed.post(LIVE_PRICE, u64::MAX), Err(Error::TooSoon));
    assert_eq!(feed.last(), record(LIVE_PRICE, u64::MAX - 600));

    let world = World::new();
    world
        .env
        .ledger()
        .with_mut(|ledger| ledger.timestamp = u64::MAX);
    let price = world
        .env
        .register(GoldPrice, (world.someone(), LIVE_PRICE, u64::MAX));
    let client = GoldPriceClient::new(&world.env, &price);
    assert_eq!(client.lastprice(&gold()), record(LIVE_PRICE, u64::MAX));
}

// C9, C15
#[test]
fn the_largest_price_is_handled_without_overflow() {
    let feed = Feed::starting_at(i128::MAX);
    assert_eq!(feed.last(), record(i128::MAX, LIVE_ROUND));
    let tenth = i128::MAX / 10;

    feed.world.set_clock(LIVE_ROUND + 400);
    assert_eq!(
        feed.post(i128::MAX - tenth - 1, LIVE_ROUND + 240),
        Err(Error::TooFar)
    );
    assert_eq!(feed.post(i128::MIN, LIVE_ROUND + 240), Err(Error::BadPrice));
    assert_eq!(feed.post(i128::MAX - tenth, LIVE_ROUND + 240), Ok(()));

    // Back up to the top is more than a tenth of the lower price.
    feed.world.set_clock(LIVE_ROUND + 640);
    assert_eq!(feed.post(i128::MAX, LIVE_ROUND + 480), Err(Error::TooFar));

    // A day on, the whole range in both directions.
    let later = LIVE_ROUND + 240 + DAY_SECS + 1;
    feed.world.set_clock(later + 100);
    assert_eq!(feed.post(1, later), Ok(()));
    feed.world.set_clock(later + DAY_SECS + 200);
    assert_eq!(feed.post(i128::MAX, later + DAY_SECS + 1), Ok(()));
    assert_eq!(feed.last(), record(i128::MAX, later + DAY_SECS + 1));
}

// C13
#[test]
fn a_post_publishes_the_new_price_and_only_the_last_price_is_kept() {
    let feed = Feed::new();
    let env = &feed.world.env;
    feed.world.set_clock(LIVE_ROUND + 600);
    assert_eq!(feed.post(FIVE_PERCENT_UP, LIVE_ROUND + 300), Ok(()));
    let posted = Posted {
        price: FIVE_PERCENT_UP,
        timestamp: LIVE_ROUND + 300,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&feed.price),
        [posted.to_xdr(env, &feed.price)]
    );

    feed.world.set_clock(LIVE_ROUND + 900);
    assert_eq!(feed.post(LIVE_PRICE, LIVE_ROUND + 600), Ok(()));
    let records = feed.world.records(&feed.price);
    assert_eq!(records.keys().collect::<std::vec::Vec<_>>(), [&INSTANCE]);
    assert_eq!(feed.last(), record(LIVE_PRICE, LIVE_ROUND + 600));
}

// C12
#[test]
fn nothing_but_a_post_changes_the_price_and_nothing_changes_the_keeper() {
    let feed = Feed::new();
    let world = &feed.world;
    let env = &world.env;
    let newcomer = world.someone();
    env.mock_all_auths();
    for name in [
        "__constructor",
        "set_keeper",
        "set_price",
        "set_admin",
        "upgrade",
        "update",
    ] {
        let args: Vec<Val> = (newcomer.clone(), LIVE_PRICE, LIVE_ROUND + 100).into_val(env);
        let outcome =
            env.try_invoke_contract::<Val, Raw>(&feed.price, &Symbol::new(env, name), args);
        assert!(outcome.is_err(), "{name} was accepted");
    }
    env.set_auths(&[]);
    assert_eq!(feed.client().keeper(), feed.keeper);
    assert_eq!(feed.last(), record(LIVE_PRICE, LIVE_ROUND));
}

// C12
#[test]
fn the_price_contract_numbers_its_refusals_401_to_406_and_shares_none() {
    let ours = [
        Error::BadPrice,
        Error::FuturePrice,
        Error::OldPrice,
        Error::NotNewer,
        Error::TooFar,
        Error::TooSoon,
    ];
    assert_eq!(
        ours.map(|error| error as u32),
        [401, 402, 403, 404, 405, 406]
    );
    for code in 0..=1_000 {
        let raw = Raw::from_contract_error(code);
        let owners = [
            gold_price::Error::try_from(raw).is_ok(),
            plan::Error::try_from(raw).is_ok(),
            gold_desk::Error::try_from(raw).is_ok(),
            faucet::Error::try_from(raw).is_ok(),
        ];
        let count = owners.iter().filter(|owner| **owner).count();
        assert!(
            count <= 1,
            "error {code} means something in {count} contracts"
        );
    }
}

// C15, C16
#[test]
fn the_real_desk_sells_at_the_copied_price() {
    let feed = Feed::new();
    let world = &feed.world;
    let env = &world.env;
    let desk = feed.desk();
    let payer = world.someone();
    let to = world.someone();
    world.claim_dollars(&payer);

    let grams =
        GoldDeskClient::new(env, &desk)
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
        env.events().all().filter_by_contract(&desk),
        [sold.to_xdr(env, &desk)]
    );
    assert_eq!(grams, HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.gold_of(&to), HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.usd_of(&payer), 900 * ONE_DOLLAR);
}

// C15
#[test]
fn the_real_desk_refuses_a_copied_price_901_seconds_old_with_106() {
    let feed = Feed::new();
    let world = &feed.world;
    let desk = GoldDeskClient::new(&world.env, &feed.desk());
    assert_eq!(gold_desk::Error::StalePrice as u32, 106);

    world.set_clock(LIVE_ROUND + 900);
    assert_eq!(desk.quote(&HUNDRED_DOLLARS).grams, HUNDRED_DOLLARS_OF_GOLD);
    world.set_clock(LIVE_ROUND + 901);
    assert_eq!(
        desk.try_quote(&HUNDRED_DOLLARS),
        Err(Ok(gold_desk::Error::StalePrice))
    );
    let payer = world.someone();
    world.claim_dollars(&payer);
    let sale = desk
        .mock_all_auths()
        .try_buy(&payer, &HUNDRED_DOLLARS, &1, &payer);
    assert_eq!(sale, Err(Ok(gold_desk::Error::StalePrice)));
    assert_eq!(world.usd_of(&payer), 1_000 * ONE_DOLLAR);
}

// C15
#[test]
fn the_real_desk_sells_at_a_later_posted_price() {
    let feed = Feed::new();
    let world = &feed.world;
    let env = &world.env;
    let desk = feed.desk();
    world.set_clock(LIVE_ROUND + 1_000);
    assert_eq!(
        GoldDeskClient::new(env, &desk).try_quote(&HUNDRED_DOLLARS),
        Err(Ok(gold_desk::Error::StalePrice))
    );

    assert_eq!(feed.post(FIVE_PERCENT_UP, LIVE_ROUND + 600), Ok(()));
    let payer = world.someone();
    world.claim_dollars(&payer);
    let grams =
        GoldDeskClient::new(env, &desk)
            .mock_all_auths()
            .buy(&payer, &HUNDRED_DOLLARS, &1, &payer);
    let sold = Sold {
        payer: payer.clone(),
        to: payer.clone(),
        usd: HUNDRED_DOLLARS,
        grams: HUNDRED_DOLLARS_FIVE_PERCENT_UP,
        price: FIVE_PERCENT_UP,
        timestamp: LIVE_ROUND + 600,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&desk),
        [sold.to_xdr(env, &desk)]
    );
    assert_eq!(grams, HUNDRED_DOLLARS_FIVE_PERCENT_UP);
    assert_eq!(world.gold_of(&payer), HUNDRED_DOLLARS_FIVE_PERCENT_UP);
}

// C13
#[test]
fn a_post_renews_the_contract_once_a_day_like_the_other_contracts() {
    assert_eq!(gold_price::TOP_UP_LEDGERS, TOP_UP_LEDGERS);
    let instance_life = |feed: &Feed| {
        let world = &feed.world;
        world.life_left(world.records(&feed.price)[&INSTANCE].1)
    };
    let post_now = |feed: &Feed| {
        let world = &feed.world;
        let now = world.now();
        world
            .with_life_rule_checked(&feed.price, || feed.post(LIVE_PRICE, now))
            .unwrap();
    };

    let feed = Feed::new();
    let longest = feed.world.max_life();
    assert_eq!(instance_life(&feed), longest);
    feed.world.advance_ledgers(RENEW_AFTER_LEDGERS);
    post_now(&feed);
    assert_eq!(instance_life(&feed), longest - RENEW_AFTER_LEDGERS);

    let feed = Feed::new();
    feed.world.advance_ledgers(RENEW_AFTER_LEDGERS + 1);
    post_now(&feed);
    assert_eq!(instance_life(&feed), longest);

    // After 100 quiet days, two posts four minutes apart each add one day.
    let feed = Feed::new();
    feed.world.advance_ledgers(100 * RENEW_AFTER_LEDGERS + 1);
    for step in 0..2 {
        if step == 1 {
            feed.world.advance_ledgers(48);
        }
        let timestamp = feed.world.now() - 300;
        let before = instance_life(&feed);
        feed.world
            .with_life_rule_checked(&feed.price, || feed.post(LIVE_PRICE, timestamp))
            .unwrap();
        assert_eq!(instance_life(&feed) - before, TOP_UP_LEDGERS);
    }
}
