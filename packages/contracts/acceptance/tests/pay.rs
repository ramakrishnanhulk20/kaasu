//! Paying a month: what is credited, when a payment is allowed, who must
//! sign, and that a refused payment changes nothing.
//!
//! Not covered here: closed plans (leave.rs, collect.rs), bonuses (pool.rs,
//! and on_time.rs for payments made after their month), how much a plan can
//! hold (limits.rs), record
//! lives (lifetimes.rs), which records a payment touches (crowd.rs), a
//! family that is a contract with its own signature rules, and what a
//! payment costs on the network.

use acceptance::{
    call_signed, missing_signature, refusal, standard_terms, terms, Misbehaviour, World,
    LIVE_ROUND, ONE_DOLLAR, REPORTED_GRAMS, ROUND_SECS, START_TIME,
};
use plan::{Error, Paid, Shop, Terms};
use soroban_sdk::{
    events::Event,
    symbol_short,
    testutils::{AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke},
    Address, IntoVal, Val, Vec,
};

const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;

/// What 100 dollars buys at the live price, worked out by hand in desk.rs.
const HUNDRED_DOLLARS_OF_GOLD: i128 = 8_710_840;

/// Two grams.
const BONUS: i128 = 20_000_000;

/// 4,000 dollars per troy ounce, 14 decimals.
const HIGHER_PRICE: i128 = 400_000_000_000_000_000;

/// 3_110_347_680_000_000_000_000_000 / 400_000_000_000_000_000 is
/// 7_775_869.2, rounded down.
const HUNDRED_DOLLARS_OF_GOLD_AT_HIGHER_PRICE: i128 = 7_775_869;

/// One open plan, its family holding the faucet's 1,000 dollars.
struct Opened {
    world: World,
    family: Address,
    shop: Address,
    id: u32,
}

impl Opened {
    fn books(&self) {
        self.world.assert_books(
            &[(self.family.clone(), self.id)],
            std::slice::from_ref(&self.shop),
        );
    }

    fn pay(&self, min_grams: i128) -> Result<i128, Error> {
        pay(&self.world, &self.family, self.id, min_grams)
    }

    fn state(&self) -> acceptance::PlanState {
        self.world.plan_state(&self.family, self.id)
    }
}

fn opened(terms: &Terms) -> Opened {
    let world = World::new();
    let (family, shop, id) = another_plan(&world, terms);
    Opened {
        world,
        family,
        shop,
        id,
    }
}

/// Opens a plan in `world` between a new family holding 1,000 dollars and a
/// new shop.
fn another_plan(world: &World, terms: &Terms) -> (Address, Address, u32) {
    let family = world.someone();
    let shop = world.someone();
    world.claim_dollars(&family);
    let id = world.open_plan(&family, &shop, terms);
    (family, shop, id)
}

/// Pays with every signature allowed, for tests that are not about who signs.
fn pay(world: &World, family: &Address, id: u32, min_grams: i128) -> Result<i128, Error> {
    let month = world.next_month(family, id);
    pay_month(world, family, id, month, min_grams)
}

fn pay_month(
    world: &World,
    family: &Address,
    id: u32,
    month: u32,
    min_grams: i128,
) -> Result<i128, Error> {
    match world
        .plan()
        .mock_all_auths()
        .try_pay(family, &id, &month, &min_grams)
    {
        Ok(Ok(grams)) => Ok(grams),
        Err(Ok(error)) => Err(error),
        other => panic!("pay crashed: {other:?}"),
    }
}

/// Runs `call` with `signer` signing the first payment of `family`'s plan `id`
/// exactly as the family would: pay, then the desk's buy, then one dollar
/// transfer.
fn with_payment_signed_by<R>(
    world: &World,
    signer: &Address,
    family: &Address,
    id: u32,
    min_grams: i128,
    call: impl FnOnce(&[MockAuth]) -> R,
) -> R {
    let env = &world.env;
    let transfer = [MockAuthInvoke {
        contract: &world.usd,
        fn_name: "transfer",
        args: (family.clone(), world.desk.clone(), HUNDRED_DOLLARS).into_val(env),
        sub_invokes: &[],
    }];
    let buy = [MockAuthInvoke {
        contract: &world.desk,
        fn_name: "buy",
        args: (
            family.clone(),
            HUNDRED_DOLLARS,
            min_grams,
            world.plan.clone(),
        )
            .into_val(env),
        sub_invokes: &transfer,
    }];
    let pay = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "pay",
        args: (family.clone(), id, 1_u32, min_grams).into_val(env),
        sub_invokes: &buy,
    };
    call(&[MockAuth {
        address: signer,
        invoke: &pay,
    }])
}

// C2, C5
#[test]
fn the_credit_equals_the_rise_in_the_contracts_real_gold() {
    let opened = opened(&standard_terms());
    let world = &opened.world;
    let env = &world.env;
    opened.books();

    let held_before = world.gold_of(&world.plan);
    let first = world
        .plan()
        .mock_all_auths()
        .pay(&opened.family, &opened.id, &1, &1);
    let paid = Paid {
        family: opened.family.clone(),
        plan: opened.id,
        usd: HUNDRED_DOLLARS,
        grams: HUNDRED_DOLLARS_OF_GOLD,
        paid: 1,
        saved: HUNDRED_DOLLARS_OF_GOLD,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.plan),
        [paid.to_xdr(env, &world.plan)]
    );
    assert_eq!(first, HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.gold_of(&world.plan) - held_before, first);
    assert_eq!(
        world.plan().get_plan(&opened.family, &opened.id).grams,
        first
    );
    assert_eq!(world.plan().get_shop(&opened.shop).owed, first);
    assert_eq!(world.plan().totals().owed, first);
    assert_eq!(world.usd_of(&opened.family), 900 * ONE_DOLLAR);
    opened.books();

    // A dearer second month buys fewer grams. The credit follows the gold.
    let due = START_TIME + 60;
    world.move_to(due);
    world
        .oracle()
        .set_price(&HIGHER_PRICE, &(due - due % ROUND_SECS));
    let held_before = world.gold_of(&world.plan);
    let second = world
        .plan()
        .mock_all_auths()
        .pay(&opened.family, &opened.id, &2, &1);
    let saved = HUNDRED_DOLLARS_OF_GOLD + HUNDRED_DOLLARS_OF_GOLD_AT_HIGHER_PRICE;
    let paid = Paid {
        family: opened.family.clone(),
        plan: opened.id,
        usd: HUNDRED_DOLLARS,
        grams: HUNDRED_DOLLARS_OF_GOLD_AT_HIGHER_PRICE,
        paid: 2,
        saved,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.plan),
        [paid.to_xdr(env, &world.plan)]
    );
    assert_eq!(second, HUNDRED_DOLLARS_OF_GOLD_AT_HIGHER_PRICE);
    assert_eq!(world.gold_of(&world.plan) - held_before, second);
    let plan = world.plan().get_plan(&opened.family, &opened.id);
    assert_eq!(plan.grams, 16_486_709);
    assert_eq!(plan.paid, 2);
    assert_eq!(world.plan().get_shop(&opened.shop).owed, 16_486_709);
    assert_eq!(world.plan().totals().owed, 16_486_709);
    opened.books();
}

// C2, C6
#[test]
fn a_payment_is_refused_one_second_before_it_is_due_and_accepted_at_and_after() {
    let opened = opened(&standard_terms());
    let world = &opened.world;
    let (other_family, other_shop, other_id) = another_plan(world, &standard_terms());
    let books = || {
        world.assert_books(
            &[
                (opened.family.clone(), opened.id),
                (other_family.clone(), other_id),
            ],
            &[opened.shop.clone(), other_shop.clone()],
        )
    };

    // The first payment is due the second the plan opens.
    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(
        pay(world, &other_family, other_id, 1),
        Ok(HUNDRED_DOLLARS_OF_GOLD)
    );
    books();

    let second_due = START_TIME + 60;
    world.move_to(second_due - 1);
    let before = opened.state();
    assert_eq!(opened.pay(1), Err(Error::NotDueYet));
    assert_eq!(opened.state(), before);
    books();

    world.move_to(second_due);
    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(world.plan().get_plan(&opened.family, &opened.id).paid, 2);
    books();

    world.move_to(second_due + 1);
    assert_eq!(
        pay(world, &other_family, other_id, 1),
        Ok(HUNDRED_DOLLARS_OF_GOLD)
    );
    assert_eq!(world.plan().get_plan(&other_family, &other_id).paid, 2);
    books();
}

// C2, C6
#[test]
fn the_last_payment_is_accepted_at_end_minus_one_and_refused_at_end() {
    let two_months = terms(HUNDRED_DOLLARS, 2, 60, 0);
    let opened = opened(&two_months);
    let world = &opened.world;
    let (other_family, other_shop, other_id) = another_plan(world, &two_months);
    let books = || {
        world.assert_books(
            &[
                (opened.family.clone(), opened.id),
                (other_family.clone(), other_id),
            ],
            &[opened.shop.clone(), other_shop.clone()],
        )
    };
    let end = START_TIME + 2 * 60;

    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(
        pay(world, &other_family, other_id, 1),
        Ok(HUNDRED_DOLLARS_OF_GOLD)
    );

    world.move_to(end - 1);
    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(world.plan().get_plan(&opened.family, &opened.id).paid, 2);
    books();

    for late in [end, end + 1] {
        world.move_to(late);
        let before = world.plan_state(&other_family, other_id);
        assert_eq!(
            pay(world, &other_family, other_id, 1),
            Err(Error::PaymentsOver),
            "at {late}"
        );
        assert_eq!(world.plan_state(&other_family, other_id), before);
        books();
    }
}

// C2, C4, C6
#[test]
fn missed_months_can_be_caught_up_in_one_go_but_the_bonus_goes_back_to_the_shop() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let (family, id) = world.family_with_plan(&shop, &terms(HUNDRED_DOLLARS, 5, 60, BONUS));
    let holders = [&family, &shop, &world.plan];
    let books = || world.assert_books(&[(family.clone(), id)], std::slice::from_ref(&shop));

    // Payment 4 falls due now; payments 1 to 3 were missed. The first late
    // payment sends the bonus back to the shop in the same call; the
    // others find none left. Every payment still buys its gold.
    world.move_to(START_TIME + 3 * 60);
    for k in 1..=4 {
        assert_eq!(
            world.assert_pays(&family, id),
            HUNDRED_DOLLARS_OF_GOLD,
            "payment {k}"
        );
        let plan = world.plan().get_plan(&family, &id);
        assert_eq!((plan.paid, plan.bonus), (k, 0));
        books();
    }
    world.assert_refused(&holders, Error::NotDueYet, || world.pay(&family, id));

    assert_eq!(
        world.plan().get_plan(&family, &id).grams,
        4 * HUNDRED_DOLLARS_OF_GOLD
    );
    assert_eq!(world.usd_of(&family), 600 * ONE_DOLLAR);
    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: BONUS,
            reserved: 0,
            owed: 4 * HUNDRED_DOLLARS_OF_GOLD,
            open_plans: 1,
        }
    );

    // The last month paid on time does not bring the bonus back.
    world.move_to(START_TIME + 4 * 60);
    assert_eq!(world.assert_pays(&family, id), HUNDRED_DOLLARS_OF_GOLD);
    world.move_to(START_TIME + 5 * 60);
    world.assert_refused(&holders, Error::NoBonus, || world.knock(&family, id));
    books();
}

// C2, C6
#[test]
fn no_payment_is_accepted_past_the_number_of_months() {
    let opened = opened(&terms(HUNDRED_DOLLARS, 2, 60, 0));
    let world = &opened.world;
    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    world.move_to(START_TIME + 60);
    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));

    for later in [START_TIME + 61, START_TIME + 120, START_TIME + 10_000] {
        world.move_to(later);
        let before = opened.state();
        assert_eq!(opened.pay(1), Err(Error::AllPaid), "at {later}");
        assert_eq!(opened.state(), before);
        opened.books();
    }
    assert_eq!(world.usd_of(&opened.family), 800 * ONE_DOLLAR);
}

// C9
#[test]
fn a_minimum_of_zero_or_below_is_refused() {
    let opened = opened(&standard_terms());
    let before = opened.state();
    for min_grams in [0, -1, i128::MIN] {
        assert_eq!(opened.pay(min_grams), Err(Error::BadAmount), "{min_grams}");
    }
    assert_eq!(opened.state(), before);
    opened.books();
}

/// Pays through a desk that misbehaves and checks that the plan contract
/// refuses with `expected` and that nothing anywhere changed.
fn assert_plan_refuses(behaviour: Misbehaviour, min_grams: i128, expected: Error) {
    let world = World::with_fake_desk(behaviour);
    let (family, shop, id) = another_plan(&world, &standard_terms());
    let before = world.plan_state(&family, id);

    assert_eq!(
        pay(&world, &family, id, min_grams),
        Err(expected),
        "{behaviour:?}"
    );
    assert_eq!(world.plan_state(&family, id), before, "{behaviour:?}");
    assert_eq!(world.usd_of(&family), 1_000 * ONE_DOLLAR);
    world.assert_books(&[(family, id)], &[shop]);
}

// C2, C5
#[test]
fn a_desk_that_creates_less_gold_than_it_reports_is_refused() {
    assert_plan_refuses(Misbehaviour::MintsLess, 1, Error::GoldMismatch);
}

// C2, C5
#[test]
fn a_desk_that_creates_more_gold_than_it_reports_is_refused() {
    assert_plan_refuses(Misbehaviour::MintsMore, 1, Error::GoldMismatch);
}

// C2, C5
#[test]
fn a_desk_that_reports_gold_but_creates_none_is_refused() {
    assert_plan_refuses(Misbehaviour::MintsNothing, 1, Error::GoldMismatch);
}

// C2, C5
#[test]
fn gold_sent_in_by_an_extra_transfer_during_the_payment_is_refused() {
    assert_plan_refuses(Misbehaviour::ExtraTransfer, 1, Error::GoldMismatch);
}

// C5, C9
#[test]
fn a_payment_that_buys_no_gold_is_refused() {
    assert_plan_refuses(Misbehaviour::SellsNothing, 1, Error::GoldMismatch);
}

// C5
#[test]
fn a_desk_that_ignores_the_familys_minimum_is_refused() {
    assert_plan_refuses(
        Misbehaviour::IgnoresMinimum,
        REPORTED_GRAMS,
        Error::BelowMinimum,
    );
}

// C1
#[test]
fn a_stranger_naming_the_familys_plan_is_refused_for_the_missing_signature() {
    let opened = opened(&standard_terms());
    let world = &opened.world;
    let env = &world.env;
    let stranger = world.someone();
    let args: Vec<Val> = (opened.family.clone(), opened.id, 1_u32, 1_i128).into_val(env);
    let before = opened.state();

    // The plan's own shop is a stranger to the family's payments too.
    for signer in [&stranger, &opened.shop] {
        let outcome =
            with_payment_signed_by(world, signer, &opened.family, opened.id, 1, |auths| {
                call_signed::<i128>(env, &world.plan, "pay", args.clone(), auths)
            });
        assert_eq!(outcome, Err(missing_signature()), "signed by {signer:?}");
        assert_eq!(opened.state(), before);
        opened.books();
    }

    let by_family = with_payment_signed_by(
        world,
        &opened.family,
        &opened.family,
        opened.id,
        1,
        |auths| call_signed::<i128>(env, &world.plan, "pay", args.clone(), auths),
    );
    assert_eq!(by_family, Ok(HUNDRED_DOLLARS_OF_GOLD));
    opened.books();
}

// C1
#[test]
fn a_stranger_naming_itself_with_the_familys_number_finds_no_plan() {
    let opened = opened(&standard_terms());
    let world = &opened.world;
    let env = &world.env;
    let stranger = world.someone();
    world.claim_dollars(&stranger);
    let before = opened.state();

    // Fully signed by the stranger, for the stranger's own name.
    let outcome = with_payment_signed_by(world, &stranger, &stranger, opened.id, 1, |auths| {
        call_signed::<i128>(
            env,
            &world.plan,
            "pay",
            (stranger.clone(), opened.id, 1_u32, 1_i128).into_val(env),
            auths,
        )
    });
    assert_eq!(outcome, Err(refusal(Error::NoSuchPlan as u32)));
    assert_eq!(
        world.plan().try_get_plan(&stranger, &opened.id),
        Err(Ok(Error::NoSuchPlan))
    );
    assert_eq!(opened.state(), before);
    assert_eq!(world.usd_of(&stranger), 1_000 * ONE_DOLLAR);
    opened.books();
}

// C1
#[test]
fn a_family_naming_a_number_it_does_not_have_finds_no_plan() {
    let opened = opened(&standard_terms());
    let world = &opened.world;
    let before = opened.state();
    for id in [0, opened.id + 1, u32::MAX] {
        assert_eq!(
            pay(world, &opened.family, id, 1),
            Err(Error::NoSuchPlan),
            "plan {id}"
        );
        assert_eq!(
            world.plan().try_get_plan(&opened.family, &id),
            Err(Ok(Error::NoSuchPlan))
        );
    }
    assert_eq!(opened.state(), before);
    opened.books();
}

// C5, C9
#[test]
fn a_failed_payment_leaves_the_familys_dollars_untouched() {
    // This desk takes the dollars before the plan finds the gold short, so
    // the dollars come back only because the whole call is undone.
    let world = World::with_fake_desk(Misbehaviour::MintsLess);
    let (family, shop, id) = another_plan(&world, &standard_terms());
    assert_eq!(pay(&world, &family, id, 1), Err(Error::GoldMismatch));
    assert_eq!(world.usd_of(&family), 1_000 * ONE_DOLLAR);
    assert_eq!(world.usd_of(&world.desk), 0);
    world.assert_books(&[(family, id)], &[shop]);

    // The real desk refusing a price that went stale. Its refusal reaches
    // the family with the desk's own number. Ten-minute months keep the
    // plan open while the price ages past 900 seconds.
    let opened = opened(&terms(HUNDRED_DOLLARS, 3, 600, 0));
    let world = &opened.world;
    let env = &world.env;
    world.set_clock(LIVE_ROUND + 901);
    let before = opened.state();
    let outcome = with_payment_signed_by(
        world,
        &opened.family,
        &opened.family,
        opened.id,
        1,
        |auths| {
            call_signed::<i128>(
                env,
                &world.plan,
                "pay",
                (opened.family.clone(), opened.id, 1_u32, 1_i128).into_val(env),
                auths,
            )
        },
    );
    assert_eq!(outcome, Err(refusal(gold_desk::Error::StalePrice as u32)));
    assert_eq!(opened.state(), before);
    assert_eq!(world.usd_of(&opened.family), 1_000 * ONE_DOLLAR);
    opened.books();
}

// C1
#[test]
fn an_unknown_plan_is_refused() {
    let world = World::new();
    let family = world.someone();
    for id in [0, 1, u32::MAX] {
        assert_eq!(
            world.plan().try_pay(&family, &id, &1, &1),
            Err(Ok(Error::NoSuchPlan)),
            "plan {id}"
        );
    }
    let (family, shop, id) = another_plan(&world, &standard_terms());
    assert_eq!(id, 1);
    assert_eq!(
        world.plan().try_pay(&family, &2, &1, &1),
        Err(Ok(Error::NoSuchPlan))
    );
    assert_eq!(
        world.plan().try_get_plan(&family, &2),
        Err(Ok(Error::NoSuchPlan))
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C1, C9
#[test]
fn the_family_signs_exactly_pay_then_buy_then_one_dollar_transfer() {
    let opened = opened(&standard_terms());
    let world = &opened.world;
    let env = &world.env;
    let family = &opened.family;

    let outcome = with_payment_signed_by(world, family, family, opened.id, 1, |auths| {
        world
            .plan()
            .mock_auths(auths)
            .try_pay(family, &opened.id, &1, &1)
    });
    assert_eq!(
        env.auths(),
        [(
            family.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    world.plan.clone(),
                    symbol_short!("pay"),
                    (family.clone(), opened.id, 1_u32, 1_i128).into_val(env),
                )),
                sub_invocations: vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        world.desk.clone(),
                        symbol_short!("buy"),
                        (family.clone(), HUNDRED_DOLLARS, 1_i128, world.plan.clone()).into_val(env),
                    )),
                    sub_invocations: vec![AuthorizedInvocation {
                        function: AuthorizedFunction::Contract((
                            world.usd.clone(),
                            symbol_short!("transfer"),
                            (family.clone(), world.desk.clone(), HUNDRED_DOLLARS).into_val(env),
                        )),
                        sub_invocations: vec![],
                    }],
                }],
            },
        )]
    );
    assert_eq!(outcome, Ok(Ok(HUNDRED_DOLLARS_OF_GOLD)));
    assert_eq!(world.usd_of(family), 900 * ONE_DOLLAR);
    assert_eq!(world.usd_of(&world.desk), HUNDRED_DOLLARS);
    opened.books();
}

// C1, C2
#[test]
fn a_payment_touches_only_its_own_plan_and_shop() {
    let opened = opened(&standard_terms());
    let world = &opened.world;
    let (other_family, other_shop, other_id) = another_plan(world, &standard_terms());
    let other_plan = world.plan().get_plan(&other_family, &other_id);
    let other_shop_record = world.plan().get_shop(&other_shop);

    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(world.plan().get_plan(&other_family, &other_id), other_plan);
    assert_eq!(world.plan().get_shop(&other_shop), other_shop_record);
    assert_eq!(world.usd_of(&other_family), 1_000 * ONE_DOLLAR);
    world.assert_books(
        &[(opened.family.clone(), opened.id), (other_family, other_id)],
        &[opened.shop.clone(), other_shop],
    );
}

// C2, C5
#[test]
fn gold_sent_straight_to_the_contract_is_held_but_credited_to_nobody() {
    let opened = opened(&standard_terms());
    let world = &opened.world;
    let outsider = world.someone();
    world.claim_dollars(&outsider);

    // Anyone can buy gold and name the plan contract as the receiver.
    let stray = world
        .desk()
        .mock_all_auths()
        .buy(&outsider, &HUNDRED_DOLLARS, &1, &world.plan);
    let totals = world.plan().totals();
    assert_eq!(totals.held, stray);
    assert_eq!(totals.owed, 0);
    opened.books();

    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(
        world.plan().get_plan(&opened.family, &opened.id).grams,
        HUNDRED_DOLLARS_OF_GOLD
    );
    let totals = world.plan().totals();
    assert_eq!(totals.owed, HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(totals.held, stray + HUNDRED_DOLLARS_OF_GOLD);
    opened.books();
}

// C23
#[test]
fn a_month_already_paid_is_refused_even_when_the_next_one_is_due() {
    let opened = opened(&terms(HUNDRED_DOLLARS, 3, 60, 0));
    let world = &opened.world;
    let family = &opened.family;

    // Two months are due, so a payment sent twice would pay both.
    world.move_to(START_TIME + 60);
    assert_eq!(
        pay_month(world, family, opened.id, 1, 1),
        Ok(HUNDRED_DOLLARS_OF_GOLD)
    );
    let before = opened.state();
    assert_eq!(
        pay_month(world, family, opened.id, 1, 1),
        Err(Error::WrongMonth)
    );
    assert_eq!(opened.state(), before);
    assert_eq!(world.usd_of(family), 900 * ONE_DOLLAR);
    assert_eq!(
        pay_month(world, family, opened.id, 2, 1),
        Ok(HUNDRED_DOLLARS_OF_GOLD)
    );
    opened.books();

    // A repeat is called a repeat, also when the next month is not due and
    // when the plan's months are over.
    for later in [START_TIME + 61, START_TIME + 3 * 60, START_TIME + 10_000] {
        world.move_to(later);
        for month in [1, 2] {
            assert_eq!(
                pay_month(world, family, opened.id, month, 1),
                Err(Error::WrongMonth),
                "month {month} at {later}"
            );
        }
    }
    assert_eq!(world.usd_of(family), 800 * ONE_DOLLAR);
    opened.books();
}

// C23
#[test]
fn a_month_cannot_be_skipped() {
    let opened = opened(&terms(HUNDRED_DOLLARS, 3, 60, 0));
    let world = &opened.world;
    world.move_to(START_TIME + 120);
    let before = opened.state();
    for month in [0, 2, 3, 4, u32::MAX] {
        assert_eq!(
            pay_month(world, &opened.family, opened.id, month, 1),
            Err(Error::WrongMonth),
            "month {month}"
        );
    }
    assert_eq!(opened.state(), before);
    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    opened.books();
}

// C23
#[test]
fn a_repeat_of_the_last_month_finds_every_month_paid() {
    let opened = opened(&terms(HUNDRED_DOLLARS, 2, 60, 0));
    let world = &opened.world;
    world.move_to(START_TIME + 60);
    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(opened.pay(1), Ok(HUNDRED_DOLLARS_OF_GOLD));
    let before = opened.state();
    for month in [1, 2, 3] {
        assert_eq!(
            pay_month(world, &opened.family, opened.id, month, 1),
            Err(Error::AllPaid),
            "month {month}"
        );
    }
    assert_eq!(opened.state(), before);
}
