//! Knocking, answering, claiming a missed answer and releasing the bonus:
//! who signs each, every refusal with its exact error, and every time
//! boundary one second before, at and after, for months of 5, 119, 120 and
//! 121 seconds and 30 days, so both sides of the 30-second floor are
//! covered.
//!
//! Not covered here: collecting (collect.rs), long runs of good and bad
//! faith (good_and_bad_faith.rs), random sequences (books.rs), a time too
//! late to write down (a plan would have to start within a few months of
//! the largest time the ledger can hold), a family or shop that is a
//! contract with its own signature rules, and what each call costs on the
//! network.

use acceptance::{
    call_signed, missing_signature, refusal, terms, PlanKey, World, ONE_DOLLAR,
    RENEW_AFTER_LEDGERS, START_TIME, TOP_UP_LEDGERS,
};
use plan::{Error, Left, Terms, MIN_ANSWER_SECS};
use soroban_sdk::{
    events::Event,
    testutils::{Events, MockAuth, MockAuthInvoke},
    xdr, Address, Env, IntoVal, TryFromVal, Val, Vec,
};

const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;

/// What 100 dollars buys at the live price, worked out by hand in desk.rs.
const HUNDRED_DOLLARS_OF_GOLD: i128 = 8_710_840;

const ONE_GRAM: i128 = 10_000_000;
const BONUS: i128 = 2 * ONE_GRAM;

/// What a family that paid all three months takes home with the bonus.
const EVERY_GRAM_AND_THE_BONUS: i128 = 3 * HUNDRED_DOLLARS_OF_GOLD + BONUS;

const DAY: u64 = 24 * 60 * 60;
const THIRTY_DAYS: u64 = 30 * DAY;

/// The first second after the last of 3 one-minute months.
const END: u64 = START_TIME + 3 * 60;

/// A quarter of a one-minute month is 15 seconds, so the 30-second floor
/// applies.
const ANSWER_SECS: u64 = 30;

/// The close of collection: four answer times after the end.
const CLOSE: u64 = END + 4 * ANSWER_SECS;

/// 100 dollars a month for 3 one-minute months, with a bonus of 2 grams.
fn bonus_terms() -> Terms {
    terms(HUNDRED_DOLLARS, 3, 60, BONUS)
}

type PlanId = (Address, u32);

/// New families, one per entry, each with a plan opened now at the entry's
/// shop on its terms, each making the entry's number of payments, every one
/// within its own month. The clock then stands at the last month's first
/// second. All entries share one month length.
fn plans_paid<const N: usize>(world: &World, entries: [(&Address, &Terms, u32); N]) -> [PlanId; N] {
    let start = world.now();
    let plans = entries.map(|(shop, terms, _)| world.family_with_plan(shop, terms));
    let paying: std::vec::Vec<(&Address, u32, u32)> = plans
        .iter()
        .zip(&entries)
        .map(|((family, id), (_, _, payments))| (family, *id, *payments))
        .collect();
    world.pay_on_time(&paying);
    let last_month = u64::from(entries[0].1.months - 1) * entries[0].1.period_secs;
    world.move_to(start + last_month);
    for ((family, id), (_, _, payments)) in plans.iter().zip(entries) {
        assert_eq!(
            world.plan().get_plan(family, id).grams,
            i128::from(payments) * HUNDRED_DOLLARS_OF_GOLD
        );
    }
    plans
}

/// New families, one per shop, each with a plan opened now on `terms` and
/// every month paid.
fn full_plans<const N: usize>(world: &World, shops: [&Address; N], terms: &Terms) -> [PlanId; N] {
    plans_paid(world, shops.map(|shop| (shop, terms, terms.months)))
}

/// Calls `function` on the plan with exactly the signatures of `signers`,
/// each on the call's own arguments, and returns the network's own error
/// on refusal.
fn signed_by<T: TryFromVal<Env, Val>>(
    world: &World,
    function: &str,
    (family, id): &PlanId,
    signers: &[&Address],
) -> Result<T, soroban_sdk::Error> {
    let env = &world.env;
    let args: Vec<Val> = (family.clone(), *id).into_val(env);
    let invoke = MockAuthInvoke {
        contract: &world.plan,
        fn_name: function,
        args: args.clone(),
        sub_invokes: &[],
    };
    let auths: std::vec::Vec<MockAuth> = signers
        .iter()
        .map(|address| MockAuth {
            address,
            invoke: &invoke,
        })
        .collect();
    call_signed(env, &world.plan, function, args, &auths)
}

/// Every collection-day boundary on plans of three months of `period`
/// seconds, where the shop has `w` seconds to answer: one second before, at
/// and after each, in the order the clock passes them. A call that is
/// accepted uses a plan of its own, so each refusal meets a plan in the
/// state the boundary is about.
fn every_boundary_holds(period: u64, w: u64) {
    let world = World::new();
    let shop = world.shop_with_pool(11 * BONUS);
    let plan_terms = terms(HUNDRED_DOLLARS, 3, period, BONUS);
    let end = START_TIME + 3 * period;
    let close = end + 4 * w;

    let full = (&shop, &plan_terms, 3);
    // Only the last month is missing, so the bonus is free from the end.
    let two_months = (&shop, &plan_terms, 2);
    let [answered_at_once, answered_last, answered_late, claimed, knocked_after, last_knock, last_knock_too, refused_late, quiet, short, short_too] =
        plans_paid(
            &world,
            [
                full, full, full, full, full, full, full, full, full, two_months, two_months,
            ],
        );
    let plans = [
        &answered_at_once,
        &answered_last,
        &answered_late,
        &claimed,
        &knocked_after,
        &last_knock,
        &last_knock_too,
        &refused_late,
        &quiet,
        &short,
        &short_too,
    ];
    let mut holders: std::vec::Vec<&Address> = plans.iter().map(|(family, _)| family).collect();
    holders.extend([&shop, &world.plan]);
    let at = |time: u64| world.set_clock(time);
    let knock_refused = |(family, id): &PlanId, error| {
        world.assert_refused(&holders, error, || world.knock(family, *id))
    };
    let answer_refused = |(family, id): &PlanId, error| {
        world.assert_refused(&holders, error, || world.answer(family, *id))
    };
    let claim_refused = |(family, id): &PlanId, error| {
        world.assert_refused(&holders, error, || world.claim_missed(family, *id))
    };
    let release_refused = |(family, id): &PlanId, error| {
        world.assert_refused(&holders, error, || world.release_bonus(family, *id))
    };
    let knocks = |(family, id): &PlanId| world.assert_knocks(family, *id, w);
    let answers = |(family, id): &PlanId| world.assert_answers(family, *id);
    let claims = |(family, id): &PlanId| world.assert_claims(family, *id);
    let releases = |(family, id): &PlanId| world.assert_releases(family, *id);

    // The knock window and the release of a short plan's bonus both open
    // at the end.
    at(end - 1);
    knock_refused(&answered_at_once, Error::TooEarly);
    release_refused(&short, Error::TooEarly);
    release_refused(&quiet, Error::TooEarly);
    answer_refused(&answered_at_once, Error::NoKnock);
    claim_refused(&answered_at_once, Error::NoKnock);

    at(end);
    for plan in [&answered_at_once, &answered_last, &answered_late, &claimed] {
        assert_eq!(knocks(plan), end + w);
    }
    knock_refused(&answered_last, Error::AlreadyKnocked);
    knock_refused(&short, Error::NotAllPaid);
    release_refused(&answered_last, Error::KnockOpen);
    assert_eq!(releases(&short), BONUS);
    answers(&answered_at_once);

    at(end + 1);
    assert_eq!(knocks(&knocked_after), end + 1 + w);
    assert_eq!(releases(&short_too), BONUS);

    // The answer window closes, and the claim window opens, W after the
    // knock.
    at(end + w - 1);
    answers(&answered_last);
    claim_refused(&claimed, Error::TooEarly);
    claim_refused(&answered_late, Error::TooEarly);

    at(end + w);
    answer_refused(&answered_late, Error::TooLate);
    assert_eq!(claims(&claimed), EVERY_GRAM_AND_THE_BONUS);
    answers(&knocked_after);
    claim_refused(&knocked_after, Error::NoKnock);

    at(end + w + 1);
    answer_refused(&answered_late, Error::TooLate);
    assert_eq!(claims(&answered_late), EVERY_GRAM_AND_THE_BONUS);

    // The knock window closes, and the release of a bonus nobody answered
    // for opens, at the close of collection.
    at(close - 1);
    for plan in [&last_knock, &last_knock_too] {
        assert_eq!(knocks(plan), close - 1 + w);
    }
    release_refused(&refused_late, Error::TooEarly);
    release_refused(&answered_at_once, Error::TooEarly);

    at(close);
    knock_refused(&refused_late, Error::TooLate);
    knock_refused(&last_knock, Error::AlreadyKnocked);
    release_refused(&last_knock, Error::KnockOpen);
    assert_eq!(releases(&refused_late), BONUS);
    assert_eq!(releases(&answered_at_once), BONUS);

    at(close + 1);
    knock_refused(&quiet, Error::TooLate);
    assert_eq!(releases(&quiet), BONUS);
    knock_refused(&quiet, Error::NoBonus);

    // An answer in the shop's last second holds the release back a full W.
    at(close + w - 2);
    answers(&last_knock);
    answers(&last_knock_too);
    at(close + 2 * w - 3);
    release_refused(&last_knock, Error::TooEarly);
    at(close + 2 * w - 2);
    assert_eq!(releases(&last_knock), BONUS);
    at(close + 2 * w - 1);
    assert_eq!(releases(&last_knock_too), BONUS);

    let all: std::vec::Vec<PlanId> = plans.iter().map(|plan| (*plan).clone()).collect();
    world.assert_books(&all, &[shop]);
}

// C6, C7, C14
#[test]
fn every_boundary_holds_for_5_second_months() {
    every_boundary_holds(5, 30);
}

// C6, C7, C14
#[test]
fn every_boundary_holds_for_119_second_months() {
    every_boundary_holds(119, 30);
}

// C6, C7, C14
#[test]
fn every_boundary_holds_for_120_second_months() {
    every_boundary_holds(120, 30);
}

// C6, C7, C14
#[test]
fn every_boundary_holds_for_121_second_months() {
    every_boundary_holds(121, 30);
}

// C6, C7, C14
#[test]
fn every_boundary_holds_for_30_day_months() {
    every_boundary_holds(THIRTY_DAYS, THIRTY_DAYS / 4);
}

// C7
#[test]
fn the_time_to_answer_is_a_quarter_month_and_never_under_30_seconds() {
    assert_eq!(MIN_ANSWER_SECS, 30);
    let world = World::new();
    let shop = world.shop_with_pool(7 * BONUS);
    // One-month plans, paid at once, in the order their ends come.
    let cases = [
        (5, 30),
        (119, 30),
        (120, 30),
        (121, 30),
        (124, 31),
        (3_600, 900),
        (THIRTY_DAYS, 648_000),
    ];
    let plans: std::vec::Vec<PlanId> = cases
        .iter()
        .map(|(period, _)| {
            let (family, id) =
                world.family_with_plan(&shop, &terms(HUNDRED_DOLLARS, 1, *period, BONUS));
            world.pay_months(&family, id, 1);
            (family, id)
        })
        .collect();
    for ((period, w), (family, id)) in cases.iter().zip(&plans) {
        let end = START_TIME + period;
        world.move_to(end);
        assert_eq!(world.assert_knocks(family, *id, *w), end + w, "{period}");
    }
}

// C1, C10
#[test]
fn only_the_family_can_knock() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let other_shop = world.shop_with_pool(BONUS);
    let [plan, other] = full_plans(&world, [&shop, &other_shop], &bonus_terms());
    let stranger = world.someone();
    world.move_to(END);
    let parties = [
        &plan.0,
        &shop,
        &other.0,
        &other_shop,
        &stranger,
        &world.plan,
    ];
    let before = world.snapshot(&parties);

    for signers in [&[][..], &[&shop][..], &[&stranger][..], &[&other.0][..]] {
        let outcome = signed_by::<u64>(&world, "knock", &plan, signers);
        assert_eq!(outcome, Err(missing_signature()), "{signers:?}");
        assert_eq!(world.snapshot(&parties), before);
    }
    let own_name = (stranger.clone(), plan.1);
    assert_eq!(
        signed_by::<u64>(&world, "knock", &own_name, &[&stranger]),
        Err(refusal(Error::NoSuchPlan as u32))
    );
    assert_eq!(world.snapshot(&parties), before);
    assert_eq!(
        signed_by::<u64>(&world, "knock", &plan, &[&plan.0]),
        Ok(END + ANSWER_SECS)
    );
}

// C1, C10
#[test]
fn only_the_plans_own_shop_can_answer() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let other_shop = world.shop_with_pool(BONUS);
    let [plan, other] = full_plans(&world, [&shop, &other_shop], &bonus_terms());
    let stranger = world.someone();
    world.move_to(END);
    world.assert_knocks(&plan.0, plan.1, ANSWER_SECS);
    world.assert_knocks(&other.0, other.1, ANSWER_SECS);
    let parties = [
        &plan.0,
        &shop,
        &other.0,
        &other_shop,
        &stranger,
        &world.plan,
    ];
    let before = world.snapshot(&parties);

    for signers in [
        &[][..],
        &[&plan.0][..],
        &[&stranger][..],
        &[&other_shop][..],
    ] {
        let outcome = signed_by::<()>(&world, "answer", &plan, signers);
        assert_eq!(outcome, Err(missing_signature()), "{signers:?}");
        assert_eq!(world.snapshot(&parties), before);
    }
    assert_eq!(signed_by::<()>(&world, "answer", &plan, &[&shop]), Ok(()));
    assert_eq!(world.plan().get_plan(&plan.0, &plan.1).knocked_at, 0);
    assert_eq!(world.plan().get_plan(&other.0, &other.1).knocked_at, END);
}

// C1, C10
#[test]
fn only_the_family_can_claim_a_missed_answer() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [plan] = full_plans(&world, [&shop], &bonus_terms());
    let stranger = world.someone();
    world.move_to(END);
    world.assert_knocks(&plan.0, plan.1, ANSWER_SECS);
    world.move_to(END + ANSWER_SECS);
    let parties = [&plan.0, &shop, &stranger, &world.plan];
    let before = world.snapshot(&parties);

    for signers in [&[][..], &[&shop][..], &[&stranger][..]] {
        let outcome = signed_by::<i128>(&world, "claim_missed", &plan, signers);
        assert_eq!(outcome, Err(missing_signature()), "{signers:?}");
        assert_eq!(world.snapshot(&parties), before);
    }
    assert_eq!(
        signed_by::<i128>(&world, "claim_missed", &plan, &[&plan.0]),
        Ok(EVERY_GRAM_AND_THE_BONUS)
    );
    assert_eq!(world.gold_of(&plan.0), EVERY_GRAM_AND_THE_BONUS);
    assert_eq!(world.gold_of(&shop), 0);
    assert_eq!(world.gold_of(&stranger), 0);
    world.assert_books(&[plan], &[shop]);
}

// C1, C10
#[test]
fn only_the_plans_own_shop_can_release_its_bonus() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let other_shop = world.shop_with_pool(BONUS);
    let [plan, other] = full_plans(&world, [&shop, &other_shop], &bonus_terms());
    let stranger = world.someone();
    world.move_to(CLOSE);
    let parties = [
        &plan.0,
        &shop,
        &other.0,
        &other_shop,
        &stranger,
        &world.plan,
    ];
    let before = world.snapshot(&parties);

    for signers in [
        &[][..],
        &[&plan.0][..],
        &[&stranger][..],
        &[&other_shop][..],
    ] {
        let outcome = signed_by::<i128>(&world, "release_bonus", &plan, signers);
        assert_eq!(outcome, Err(missing_signature()), "{signers:?}");
        assert_eq!(world.snapshot(&parties), before);
    }
    assert_eq!(
        signed_by::<i128>(&world, "release_bonus", &plan, &[&shop]),
        Ok(BONUS)
    );
    assert_eq!(world.plan().get_shop(&shop).free, BONUS);
    assert_eq!(world.plan().get_shop(&other_shop).free, 0);
    assert_eq!(world.plan().get_shop(&other_shop).reserved, BONUS);
    world.assert_books(&[plan, other], &[shop, other_shop]);
}

// C10, C11
#[test]
fn a_family_account_with_no_gold_line_gets_grams_and_bonus_in_one_claim() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let account = world.new_account();
    // A G address cannot carry a mock contract, so every signature is
    // allowed here and the signatures actually asked for are asserted.
    world.faucet().mock_all_auths().claim(&account);
    let id = world.open_plan(&account, &shop, &bonus_terms());
    world.pay_months(&account, id, 3);
    world.move_to(END);
    world.assert_knocks(&account, id, ANSWER_SECS);
    world.move_to(END + ANSWER_SECS);
    assert_eq!(world.gold_line(&account), None);

    // The helper asserts the family signed `claim_missed` with `trust`
    // inside it, and that the one transfer came from the contract.
    assert_eq!(world.assert_claims(&account, id), EVERY_GRAM_AND_THE_BONUS);
    assert_eq!(
        world.gold_line(&account),
        Some(EVERY_GRAM_AND_THE_BONUS as i64)
    );
    world.assert_books(&[(account, id)], &[shop]);
}

// C1, C3, C6
#[test]
fn a_knock_is_refused_in_the_order_the_rules_are_checked() {
    let world = World::new();
    let shop = world.shop_with_pool(2 * BONUS);
    let bonus = bonus_terms();
    let none = terms(HUNDRED_DOLLARS, 3, 60, 0);
    let [full, left, no_bonus, (short, short_id)] = plans_paid(
        &world,
        [
            (&shop, &bonus, 3),
            (&shop, &bonus, 3),
            (&shop, &none, 3),
            (&shop, &none, 2),
        ],
    );
    let never_seen = world.someone();
    let holders = [&full.0, &left.0, &no_bonus.0, &short, &shop, &world.plan];
    let refused = |family: &Address, id: u32, error| {
        world.assert_refused(&holders, error, || world.knock(family, id))
    };

    world.move_to(END - 1);
    for (family, id) in [
        (&full.0, 0),
        (&full.0, full.1 + 1),
        (&full.0, u32::MAX),
        (&never_seen, 1),
    ] {
        refused(family, id, Error::NoSuchPlan);
    }
    // No bonus is checked before the time; months missing before the bonus.
    refused(&no_bonus.0, no_bonus.1, Error::NoBonus);
    refused(&short, short_id, Error::NotAllPaid);
    refused(&full.0, full.1, Error::TooEarly);

    world.move_to(END);
    assert_eq!(
        world.leave(&left.0, left.1),
        Ok(3 * HUNDRED_DOLLARS_OF_GOLD)
    );
    refused(&left.0, left.1, Error::PlanClosed);
    refused(&no_bonus.0, no_bonus.1, Error::NoBonus);
    refused(&short, short_id, Error::NotAllPaid);
    world.assert_knocks(&full.0, full.1, ANSWER_SECS);
    refused(&full.0, full.1, Error::AlreadyKnocked);
    world.assert_books(&[full, left, no_bonus, (short, short_id)], &[shop]);
}

// C1, C3, C6
#[test]
fn an_answer_and_a_claim_are_refused_in_the_order_the_rules_are_checked() {
    let world = World::new();
    let shop = world.shop_with_pool(2 * BONUS);
    let [knocked, left] = full_plans(&world, [&shop; 2], &bonus_terms());
    let holders = [&knocked.0, &left.0, &shop, &world.plan];
    let answer_refused = |(family, id): &PlanId, error| {
        world.assert_refused(&holders, error, || world.answer(family, *id))
    };
    let claim_refused = |(family, id): &PlanId, error| {
        world.assert_refused(&holders, error, || world.claim_missed(family, *id))
    };

    world.move_to(END);
    for plan in [
        (knocked.0.clone(), 0),
        (knocked.0.clone(), 2),
        (world.someone(), 1),
    ] {
        answer_refused(&plan, Error::NoSuchPlan);
        claim_refused(&plan, Error::NoSuchPlan);
    }
    answer_refused(&knocked, Error::NoKnock);
    claim_refused(&knocked, Error::NoKnock);
    world.assert_knocks(&knocked.0, knocked.1, ANSWER_SECS);
    world.assert_knocks(&left.0, left.1, ANSWER_SECS);
    claim_refused(&knocked, Error::TooEarly);

    // Leaving ends the knock with the plan, so the plan is closed first.
    assert_eq!(
        world.leave(&left.0, left.1),
        Ok(3 * HUNDRED_DOLLARS_OF_GOLD)
    );
    world.move_to(END + ANSWER_SECS);
    answer_refused(&left, Error::PlanClosed);
    claim_refused(&left, Error::PlanClosed);
    answer_refused(&knocked, Error::TooLate);
    assert_eq!(
        world.assert_claims(&knocked.0, knocked.1),
        EVERY_GRAM_AND_THE_BONUS
    );
    world.assert_books(&[knocked, left], &[shop]);
}

// C1, C3, C4, C6
#[test]
fn a_release_is_refused_in_the_order_the_rules_are_checked() {
    let world = World::new();
    let shop = world.shop_with_pool(3 * BONUS);
    let bonus = bonus_terms();
    let none = terms(HUNDRED_DOLLARS, 3, 60, 0);
    let [knocked, released, left, no_bonus] = plans_paid(
        &world,
        [
            (&shop, &bonus, 3),
            (&shop, &bonus, 3),
            (&shop, &bonus, 3),
            (&shop, &none, 3),
        ],
    );
    let holders = [
        &knocked.0,
        &released.0,
        &left.0,
        &no_bonus.0,
        &shop,
        &world.plan,
    ];
    let refused = |(family, id): &PlanId, error| {
        world.assert_refused(&holders, error, || world.release_bonus(family, *id))
    };

    world.move_to(END);
    for plan in [
        (knocked.0.clone(), 0),
        (knocked.0.clone(), 2),
        (world.someone(), 1),
    ] {
        refused(&plan, Error::NoSuchPlan);
    }
    refused(&no_bonus, Error::NoBonus);
    world.assert_knocks(&knocked.0, knocked.1, ANSWER_SECS);
    // An open knock is checked before the time.
    refused(&knocked, Error::KnockOpen);
    refused(&released, Error::TooEarly);
    assert_eq!(
        world.leave(&left.0, left.1),
        Ok(3 * HUNDRED_DOLLARS_OF_GOLD)
    );
    refused(&left, Error::PlanClosed);

    world.move_to(CLOSE);
    refused(&knocked, Error::KnockOpen);
    assert_eq!(world.assert_releases(&released.0, released.1), BONUS);
    refused(&released, Error::NoBonus);
    refused(&no_bonus, Error::NoBonus);
    world.assert_books(&[knocked, released, left, no_bonus], &[shop]);
}

// C11, C14
#[test]
fn the_family_may_knock_again_after_each_answer_until_the_close() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [(family, id)] = full_plans(&world, [&shop], &bonus_terms());
    let holders = [&family, &shop, &world.plan];

    world.move_to(END);
    world.assert_knocks(&family, id, ANSWER_SECS);
    world.move_to(END + 5);
    world.assert_answers(&family, id);
    world.assert_refused(&holders, Error::NoKnock, || world.claim_missed(&family, id));
    // Knocking again in the second of the answer.
    assert_eq!(
        world.assert_knocks(&family, id, ANSWER_SECS),
        END + 5 + ANSWER_SECS
    );
    world.move_to(END + 10);
    world.assert_answers(&family, id);

    world.move_to(CLOSE - 1);
    assert_eq!(
        world.assert_knocks(&family, id, ANSWER_SECS),
        CLOSE - 1 + ANSWER_SECS
    );
    world.move_to(CLOSE + ANSWER_SECS - 2);
    world.assert_answers(&family, id);
    world.assert_refused(&holders, Error::TooLate, || world.knock(&family, id));
    world.assert_refused(&holders, Error::NoKnock, || world.claim_missed(&family, id));
    assert_eq!(
        world.plan().get_plan(&family, &id).answered_at,
        CLOSE + ANSWER_SECS - 2
    );

    // Every gram stays the family's to collect or take home.
    world.move_to(CLOSE + 2 * ANSWER_SECS - 2);
    assert_eq!(world.assert_releases(&family, id), BONUS);
    assert_eq!(world.leave(&family, id), Ok(3 * HUNDRED_DOLLARS_OF_GOLD));
    world.assert_books(&[(family, id)], &[shop]);
}

// C11
#[test]
fn leaving_during_an_open_knock_sends_every_gram_home_and_ends_the_knock() {
    let world = World::new();
    let env = &world.env;
    let shop = world.shop_with_pool(BONUS);
    let [(family, id)] = full_plans(&world, [&shop], &bonus_terms());
    let holders = [&family, &shop, &world.plan];

    world.move_to(END);
    world.assert_knocks(&family, id, ANSWER_SECS);
    world.move_to(END + 1);
    assert_eq!(world.leave(&family, id), Ok(3 * HUNDRED_DOLLARS_OF_GOLD));
    let left = Left {
        family: family.clone(),
        plan: id,
        shop: shop.clone(),
        grams: 3 * HUNDRED_DOLLARS_OF_GOLD,
        bonus_returned: BONUS,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.plan),
        [left.to_xdr(env, &world.plan)]
    );
    let closed = world.plan().get_plan(&family, &id);
    assert!(!closed.open);
    assert_eq!((closed.grams, closed.bonus, closed.knocked_at), (0, 0, 0));
    assert_eq!(world.gold_of(&family), 3 * HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.plan().get_shop(&shop).free, BONUS);

    world.assert_refused(&holders, Error::PlanClosed, || world.answer(&family, id));
    world.move_to(END + ANSWER_SECS);
    world.assert_refused(&holders, Error::PlanClosed, || {
        world.claim_missed(&family, id)
    });
    world.move_to(CLOSE);
    world.assert_refused(&holders, Error::PlanClosed, || {
        world.release_bonus(&family, id)
    });
    world.assert_books(&[(family, id)], &[shop]);
}

// C11, C14
#[test]
fn a_claim_made_a_year_late_still_pays_the_grams_and_the_bonus() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [(family, id)] = full_plans(&world, [&shop], &bonus_terms());
    world.move_to(END);
    world.assert_knocks(&family, id, ANSWER_SECS);
    let knocked = world.plan().get_plan(&family, &id);

    // A year on, every record the calls read has passed its life and is
    // restored by the network as the call reads it, so each refusal is
    // checked by its error and the plan, not by record lives.
    world.move_to(END + 365 * DAY);
    assert_eq!(world.answer(&family, id), Err(Error::TooLate));
    assert_eq!(world.release_bonus(&family, id), Err(Error::KnockOpen));
    assert_eq!(world.knock(&family, id), Err(Error::AlreadyKnocked));
    assert_eq!(world.plan().get_plan(&family, &id), knocked);
    assert_eq!(world.assert_claims(&family, id), EVERY_GRAM_AND_THE_BONUS);
    world.assert_books(&[(family, id)], &[shop]);
}

// C6, C14
#[test]
fn a_release_after_an_answer_waits_until_the_close_and_a_full_answer_time() {
    let world = World::new();
    let shop = world.shop_with_pool(2 * BONUS);
    let [early, late] = full_plans(&world, [&shop; 2], &bonus_terms());
    let holders = [&early.0, &late.0, &shop, &world.plan];
    let release_refused = |(family, id): &PlanId| {
        world.assert_refused(&holders, Error::TooEarly, || {
            world.release_bonus(family, *id)
        })
    };

    // Answered well before the close: the close decides.
    world.move_to(END);
    world.assert_knocks(&early.0, early.1, ANSWER_SECS);
    world.move_to(END + 10);
    world.assert_answers(&early.0, early.1);
    world.move_to(CLOSE - 1);
    release_refused(&early);
    world.assert_knocks(&late.0, late.1, ANSWER_SECS);
    world.move_to(CLOSE);
    assert_eq!(world.assert_releases(&early.0, early.1), BONUS);

    // Answered after the close: a full answer time after the answer.
    world.move_to(CLOSE + 10);
    world.assert_answers(&late.0, late.1);
    world.move_to(CLOSE + 10 + ANSWER_SECS - 1);
    release_refused(&late);
    world.move_to(CLOSE + 10 + ANSWER_SECS);
    assert_eq!(world.assert_releases(&late.0, late.1), BONUS);
    world.assert_books(&[early, late], &[shop]);
}

// C1, C22
#[test]
fn each_call_touches_only_its_own_plan_its_shop_and_for_gold_the_totals() {
    let world = World::new();
    let shop = world.party(2);
    world.mint_gold(&shop, 10 * BONUS);
    world
        .plan()
        .mock_all_auths()
        .fund_pool(&shop, &(10 * BONUS));
    let family = world.party(1);
    world.claim_dollars(&family);
    assert_eq!(world.open_plan(&family, &shop, &bonus_terms()), 1);
    assert_eq!(world.open_plan(&family, &shop, &bonus_terms()), 2);

    // Five other families at this shop or their own go through the same
    // calls around this family's.
    let mut others = vec![];
    for n in 0..5 {
        let other = world.party(10 + n);
        let other_shop = if n % 2 == 0 {
            shop.clone()
        } else {
            world.shop_with_pool(BONUS)
        };
        world.claim_dollars(&other);
        assert_eq!(world.open_plan(&other, &other_shop, &bonus_terms()), 1);
        others.push(other);
    }
    let mut paying = vec![(&family, 1, 3), (&family, 2, 3)];
    paying.extend(others.iter().map(|other| (other, 1, 3)));
    world.pay_on_time(&paying);
    let keys = |keys: &[PlanKey]| -> std::collections::BTreeSet<xdr::ScVal> {
        keys.iter().map(|key| world.key(key)).collect()
    };
    let plan_only = keys(&[PlanKey::Plan(family.clone(), 1)]);

    world.move_to(END);
    for other in &others {
        world.knock(other, 1).unwrap();
    }
    let (_, touched) = world.records_touched_by(|| world.knock(&family, 1));
    assert_eq!(touched, plan_only);

    world.move_to(END + 1);
    for other in &others {
        world.answer(other, 1).unwrap();
    }
    let (_, touched) = world.records_touched_by(|| world.answer(&family, 1));
    assert_eq!(touched, plan_only);

    world.move_to(END + 2);
    for other in others.iter().skip(1).step_by(2) {
        world.knock(other, 1).unwrap();
    }
    let (_, touched) = world.records_touched_by(|| world.knock(&family, 1));
    assert_eq!(touched, plan_only);

    world.move_to(END + 2 + ANSWER_SECS);
    for other in others.iter().skip(1).step_by(2) {
        world.claim_missed(other, 1).unwrap();
    }
    let (outcome, touched) = world.records_touched_by(|| world.claim_missed(&family, 1));
    assert_eq!(outcome, Ok(EVERY_GRAM_AND_THE_BONUS));
    assert_eq!(
        touched,
        keys(&[
            PlanKey::Plan(family.clone(), 1),
            PlanKey::Shop(shop.clone()),
            PlanKey::Counters,
        ])
    );

    world.move_to(CLOSE);
    for other in others.iter().step_by(2) {
        world.release_bonus(other, 1).unwrap();
    }
    let (outcome, touched) = world.records_touched_by(|| world.release_bonus(&family, 2));
    assert_eq!(outcome, Ok(BONUS));
    assert_eq!(
        touched,
        keys(&[
            PlanKey::Plan(family.clone(), 2),
            PlanKey::Shop(shop.clone())
        ])
    );
}

// C13
#[test]
fn knocks_and_answers_renew_the_plan_after_17_281_ledgers_and_not_at_17_280() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let (family, id) =
        world.family_with_plan(&shop, &terms(HUNDRED_DOLLARS, 1, THIRTY_DAYS, BONUS));
    world.pay_months(&family, id, 1);
    let longest = world.max_life();
    let plan_life = || {
        let records = world.records(&world.plan);
        world.life_left(records[&world.key(&PlanKey::Plan(family.clone(), id))].1)
    };
    // Thirty quiet days leave the instance far short of the longest life,
    // so each call here adds exactly one top-up to it and no more.
    let topped_up = |call: &dyn Fn() -> Result<(), Error>| {
        let before = instance_until(&world);
        world.with_life_rule_checked(&world.plan, call).unwrap();
        assert_eq!(instance_until(&world), before + TOP_UP_LEDGERS);
    };
    let knock = || topped_up(&|| world.knock(&family, id).map(|_| ()));
    let answer = || topped_up(&|| world.answer(&family, id));

    world.move_to(START_TIME + THIRTY_DAYS);
    knock();
    assert_eq!(plan_life(), longest);
    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    answer();
    assert_eq!(plan_life(), longest - RENEW_AFTER_LEDGERS);
    world.advance_ledgers(1);
    knock();
    assert_eq!(plan_life(), longest);
    world.advance_ledgers(RENEW_AFTER_LEDGERS + 1);
    answer();
    assert_eq!(plan_life(), longest);
    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    knock();
    assert_eq!(plan_life(), longest - RENEW_AFTER_LEDGERS);
}

/// The last ledger the plan contract's instance lives to.
fn instance_until(world: &World) -> u32 {
    world.records(&world.plan)[&xdr::ScVal::LedgerKeyContractInstance].1
}

// C13
#[test]
fn claims_and_releases_renew_what_they_write_after_17_281_ledgers_and_not_at_17_280() {
    let world = World::new();
    // Four-day months give the shop exactly one day, 17,280 ledgers, to
    // answer, so a claim can fall on either side of the renewal.
    let period = 4 * DAY;
    let w = DAY;
    let end = START_TIME + period;
    let close = end + 4 * w;
    let shop = world.shop_with_pool(4 * BONUS);
    world.mint_gold(&shop, 2);
    let plan_terms = terms(HUNDRED_DOLLARS, 1, period, BONUS);
    let [claimed, claimed_later, released, released_later] = std::array::from_fn(|_| {
        let (family, id) = world.family_with_plan(&shop, &plan_terms);
        world.pay_months(&family, id, 1);
        (family, id)
    });
    let longest = world.max_life();
    let lives = |(family, id): &PlanId, keys: &[PlanKey]| {
        let records = world.records(&world.plan);
        let mut keys: std::vec::Vec<xdr::ScVal> = keys.iter().map(|key| world.key(key)).collect();
        keys.push(world.key(&PlanKey::Plan(family.clone(), *id)));
        keys.iter()
            .map(|key| world.life_left(records[key].1))
            .collect::<std::vec::Vec<u32>>()
    };
    // Each returns its outcome and what it added to the instance.
    let claim = |(family, id): &PlanId| {
        let before = instance_until(&world);
        let outcome = world.with_life_rule_checked(&world.plan, || world.claim_missed(family, *id));
        (outcome, instance_until(&world) - before)
    };
    let release = |(family, id): &PlanId| {
        let before = instance_until(&world);
        let outcome =
            world.with_life_rule_checked(&world.plan, || world.release_bonus(family, *id));
        (outcome, instance_until(&world) - before)
    };
    let with_totals = [PlanKey::Shop(shop.clone()), PlanKey::Counters];
    let shop_only = [PlanKey::Shop(shop.clone())];

    // A funding renews the shop and the totals, the knocks renew the plans.
    // Those three calls also take the instance, four days short, to 17,277
    // ledgers short of the longest life.
    world.move_to(end);
    world.plan().mock_all_auths().fund_pool(&shop, &1);
    world.knock(&claimed.0, claimed.1).unwrap();
    world.knock(&claimed_later.0, claimed_later.1).unwrap();
    assert_eq!(
        world.life_left(instance_until(&world)),
        longest - (RENEW_AFTER_LEDGERS - 3)
    );
    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    assert_eq!(world.now(), end + w);
    assert_eq!(
        claim(&claimed),
        (Ok(HUNDRED_DOLLARS_OF_GOLD + BONUS), TOP_UP_LEDGERS)
    );
    assert_eq!(
        lives(&claimed, &with_totals),
        [longest - RENEW_AFTER_LEDGERS; 3]
    );
    world.advance_ledgers(1);
    assert_eq!(
        claim(&claimed_later),
        (Ok(HUNDRED_DOLLARS_OF_GOLD + BONUS), 0)
    );
    assert_eq!(lives(&claimed_later, &with_totals), [longest; 3]);

    // Answered one answer time before the close, released at the close.
    world.move_to(close - w);
    world.plan().mock_all_auths().fund_pool(&shop, &1);
    for (family, id) in [&released, &released_later] {
        world.knock(family, *id).unwrap();
        world.answer(family, *id).unwrap();
    }
    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    assert_eq!(world.now(), close);
    assert_eq!(release(&released), (Ok(BONUS), TOP_UP_LEDGERS));
    assert_eq!(
        lives(&released, &shop_only),
        [longest - RENEW_AFTER_LEDGERS; 2]
    );
    world.advance_ledgers(1);
    assert_eq!(release(&released_later), (Ok(BONUS), 0));
    assert_eq!(lives(&released_later, &shop_only), [longest; 2]);
}
