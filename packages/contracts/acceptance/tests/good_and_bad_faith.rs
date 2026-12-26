//! Collection day played out between a family and a shop that each act in
//! good or bad faith with valid signatures: a shop that answers every knock
//! in its last allowed second against a family that knocks as often as it
//! may, a shop that never answers, a shop that answers once and then shuts,
//! and a shop that signs whatever it likes. Every way of settling one plan
//! is played at every payment count, and no gram is ever paid twice.
//!
//! Not covered here: single calls and their boundaries (collect.rs,
//! knock.rs), random sequences across many plans (books.rs), a shop that
//! answers and then refuses to hand over the jewellery (a non-goal in the
//! threat model: it keeps its bonus, the family keeps its grams), one person
//! behind both accounts, and a family or shop that is a contract with its
//! own signature rules.

use acceptance::{call_signed, missing_signature, terms, World, ONE_DOLLAR, START_TIME};
use plan::{Error, Terms, Totals};
use soroban_sdk::{
    testutils::{MockAuth, MockAuthInvoke},
    Address, IntoVal, Val, Vec,
};

const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;

/// What 100 dollars buys at the live price, worked out by hand in desk.rs.
const HUNDRED_DOLLARS_OF_GOLD: i128 = 8_710_840;

const ONE_GRAM: i128 = 10_000_000;
const BONUS: i128 = 2 * ONE_GRAM;
const EVERY_GRAM: i128 = 3 * HUNDRED_DOLLARS_OF_GOLD;

const DAY: u64 = 24 * 60 * 60;
const THIRTY_DAYS: u64 = 30 * DAY;

/// The first second after the last of 3 one-minute months.
const END: u64 = START_TIME + 3 * 60;

/// A quarter of a one-minute month is 15 seconds, so the 30-second floor
/// applies.
const ANSWER_SECS: u64 = 30;

/// The close of collection: four answer times after the end.
const CLOSE: u64 = END + 4 * ANSWER_SECS;

type PlanId = (Address, u32);

/// 100 dollars a month for 3 one-minute months, with a bonus of 2 grams.
fn bonus_terms() -> Terms {
    terms(HUNDRED_DOLLARS, 3, 60, BONUS)
}

/// New families at `shop`, each with a plan opened now on `terms` and
/// every month paid within its own month. The clock then stands at the
/// last month's first second.
fn full_plans<const N: usize>(world: &World, shop: &Address, terms: &Terms) -> [PlanId; N] {
    let start = world.now();
    let plans: [PlanId; N] = std::array::from_fn(|_| world.family_with_plan(shop, terms));
    let paying: std::vec::Vec<(&Address, u32, u32)> = plans
        .iter()
        .map(|(family, id)| (family, *id, terms.months))
        .collect();
    world.pay_on_time(&paying);
    world.move_to(start + u64::from(terms.months - 1) * terms.period_secs);
    for (family, id) in &plans {
        assert_eq!(world.plan().get_plan(family, id).grams, EVERY_GRAM);
    }
    plans
}

/// The family knocks the first second it may and again the second each
/// answer lands; the shop answers each knock in its last allowed second
/// and releases the bonus the first second it may.
fn a_keen_family_meets_a_last_second_shop(period: u64, w: u64) {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [(family, id)] = full_plans(&world, &shop, &terms(HUNDRED_DOLLARS, 3, period, BONUS));
    let end = START_TIME + 3 * period;
    let close = end + 4 * w;
    let holders = [&family, &shop, &world.plan];

    let mut knocked = end;
    let mut rounds = 0;
    let answered = loop {
        world.set_clock(knocked);
        assert_eq!(world.assert_knocks(&family, id, w), knocked + w);
        rounds += 1;
        world.set_clock(knocked + 1);
        world.assert_refused(&holders, Error::AlreadyKnocked, || world.knock(&family, id));
        world.assert_refused(&holders, Error::KnockOpen, || {
            world.release_bonus(&family, id)
        });
        world.set_clock(knocked + w - 1);
        world.assert_refused(&holders, Error::TooEarly, || {
            world.claim_missed(&family, id)
        });
        world.assert_answers(&family, id);
        let answered = knocked + w - 1;
        if answered >= close {
            break answered;
        }
        knocked = answered;
    };
    assert!(rounds >= 4, "only {rounds} knocks");
    world.assert_refused(&holders, Error::TooLate, || world.knock(&family, id));
    world.assert_refused(&holders, Error::NoKnock, || world.claim_missed(&family, id));

    let release_at = close.max(answered + w);
    assert!(release_at < close + 2 * w, "held back until {release_at}");
    world.set_clock(release_at - 1);
    world.assert_refused(&holders, Error::TooEarly, || {
        world.release_bonus(&family, id)
    });
    world.set_clock(release_at);
    assert_eq!(world.assert_releases(&family, id), BONUS);

    // The family still collects every gram it paid for.
    assert_eq!(world.assert_collects(&family, id), EVERY_GRAM);
    assert_eq!(world.plan().get_shop(&shop).free, BONUS);
    world.assert_books(&[(family, id)], &[shop]);
}

// C14
#[test]
fn a_shop_answering_in_its_last_second_keeps_its_bonus_against_a_keen_family_in_5_second_months() {
    a_keen_family_meets_a_last_second_shop(5, 30);
}

// C14
#[test]
fn a_shop_answering_in_its_last_second_keeps_its_bonus_against_a_keen_family_in_1_minute_months() {
    a_keen_family_meets_a_last_second_shop(60, 30);
}

// C14
#[test]
fn a_shop_answering_in_its_last_second_keeps_its_bonus_against_a_keen_family_in_121_second_months()
{
    a_keen_family_meets_a_last_second_shop(121, 30);
}

// C14
#[test]
fn a_shop_answering_in_its_last_second_keeps_its_bonus_against_a_keen_family_in_30_day_months() {
    a_keen_family_meets_a_last_second_shop(THIRTY_DAYS, THIRTY_DAYS / 4);
}

/// The family waits for the last second of the knock window; the shop
/// answers in its own last second and releases the bonus as soon as it may.
fn a_last_second_knock_holds_the_bonus_back_under_two_answer_times(period: u64, w: u64) {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [(family, id)] = full_plans(&world, &shop, &terms(HUNDRED_DOLLARS, 3, period, BONUS));
    let close = START_TIME + 3 * period + 4 * w;
    let holders = [&family, &shop, &world.plan];

    world.set_clock(close - 1);
    assert_eq!(world.assert_knocks(&family, id, w), close - 1 + w);
    world.set_clock(close + w - 2);
    world.assert_answers(&family, id);
    world.assert_refused(&holders, Error::TooLate, || world.knock(&family, id));
    world.set_clock(close + 2 * w - 3);
    world.assert_refused(&holders, Error::TooEarly, || {
        world.release_bonus(&family, id)
    });
    world.set_clock(close + 2 * w - 2);
    assert_eq!(world.assert_releases(&family, id), BONUS);
    assert_eq!(world.assert_collects(&family, id), EVERY_GRAM);
    world.assert_books(&[(family, id)], &[shop]);
}

// C14
#[test]
fn a_knock_in_the_last_second_holds_the_bonus_back_under_two_answer_times_in_5_second_months() {
    a_last_second_knock_holds_the_bonus_back_under_two_answer_times(5, 30);
}

// C14
#[test]
fn a_knock_in_the_last_second_holds_the_bonus_back_under_two_answer_times_in_30_day_months() {
    a_last_second_knock_holds_the_bonus_back_under_two_answer_times(THIRTY_DAYS, THIRTY_DAYS / 4);
}

/// The shop never signs anything after the plans open. One family claims
/// the first second it may, the other a hundred answer times later.
fn a_silent_shop_loses_the_bonus(period: u64, w: u64) {
    let world = World::new();
    let shop = world.shop_with_pool(2 * BONUS);
    let [prompt, patient] = full_plans(&world, &shop, &terms(HUNDRED_DOLLARS, 3, period, BONUS));
    let end = START_TIME + 3 * period;
    let holders = [&prompt.0, &patient.0, &shop, &world.plan];

    world.set_clock(end);
    for (family, id) in [&prompt, &patient] {
        world.assert_knocks(family, *id, w);
    }
    world.set_clock(end + w - 1);
    world.assert_refused(&holders, Error::TooEarly, || {
        world.claim_missed(&prompt.0, prompt.1)
    });
    world.set_clock(end + w);
    assert_eq!(world.assert_claims(&prompt.0, prompt.1), EVERY_GRAM + BONUS);
    world.set_clock(end + 100 * w);
    assert_eq!(
        world.assert_claims(&patient.0, patient.1),
        EVERY_GRAM + BONUS
    );

    assert_eq!(world.gold_of(&shop), 0);
    assert_eq!(
        world.plan().totals(),
        Totals {
            owed: 0,
            pooled: 0,
            held: 0,
        }
    );
    world.assert_books(&[prompt, patient], &[shop]);
}

// C11, C14
#[test]
fn a_family_facing_a_silent_shop_gets_every_gram_and_the_bonus_in_5_second_months() {
    a_silent_shop_loses_the_bonus(5, 30);
}

// C11, C14
#[test]
fn a_family_facing_a_silent_shop_gets_every_gram_and_the_bonus_in_30_day_months() {
    a_silent_shop_loses_the_bonus(THIRTY_DAYS, THIRTY_DAYS / 4);
}

// C14
#[test]
fn a_shop_that_answers_once_and_then_shuts_loses_the_bonus_when_the_family_knocks_again() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [(family, id)] = full_plans(&world, &shop, &bonus_terms());
    let holders = [&family, &shop, &world.plan];

    world.set_clock(END);
    world.assert_knocks(&family, id, ANSWER_SECS);
    world.set_clock(END + 1);
    world.assert_answers(&family, id);
    world.set_clock(END + 2);
    assert_eq!(
        world.assert_knocks(&family, id, ANSWER_SECS),
        END + 2 + ANSWER_SECS
    );
    world.set_clock(END + 1 + ANSWER_SECS);
    world.assert_refused(&holders, Error::TooEarly, || {
        world.claim_missed(&family, id)
    });

    // Past the close the knock is still open, so the shop cannot release.
    world.set_clock(CLOSE);
    world.assert_refused(&holders, Error::KnockOpen, || {
        world.release_bonus(&family, id)
    });
    world.assert_refused(&holders, Error::TooLate, || world.answer(&family, id));
    assert_eq!(world.assert_claims(&family, id), EVERY_GRAM + BONUS);
    world.assert_books(&[(family, id)], &[shop]);
}

/// The shop alone signs every call that names the family's plan and needs
/// the family's signature, with several figures for a collection. Each is
/// refused for the missing signature and changes nothing.
fn the_shop_signs_alone(world: &World, shop: &Address, (family, id): &PlanId) {
    let env = &world.env;
    let parties = [family, shop, &world.plan];
    let before = world.snapshot(&parties);
    let saved = world.plan().get_plan(family, id).grams;
    let mut calls: std::vec::Vec<(&str, Vec<Val>)> = vec![
        ("leave", (family.clone(), *id).into_val(env)),
        ("knock", (family.clone(), *id).into_val(env)),
        ("claim_missed", (family.clone(), *id).into_val(env)),
        ("pay", (family.clone(), *id, 1_u32, 1_i128).into_val(env)),
    ];
    for grams in [saved, saved + BONUS, 0, 1, i128::MAX] {
        calls.push(("collect", (family.clone(), *id, grams).into_val(env)));
    }
    for (function, args) in calls {
        let invoke = MockAuthInvoke {
            contract: &world.plan,
            fn_name: function,
            args: args.clone(),
            sub_invokes: &[],
        };
        let signed = [MockAuth {
            address: shop,
            invoke: &invoke,
        }];
        let outcome = call_signed::<Val>(env, &world.plan, function, args, &signed);
        assert_eq!(outcome.err(), Some(missing_signature()), "{function}");
        assert_eq!(world.snapshot(&parties), before, "{function}");
    }
}

// C10, C11
#[test]
fn whatever_the_shop_signs_the_family_can_leave_with_every_gram() {
    let world = World::new();
    let shop = world.shop_with_pool(5 * BONUS);
    let plans: [PlanId; 5] = full_plans(&world, &shop, &bonus_terms());
    let leaves_with_every_gram = |(family, id): &PlanId| {
        the_shop_signs_alone(&world, &shop, &(family.clone(), *id));
        assert_eq!(
            world.leave(family, *id),
            Ok(EVERY_GRAM),
            "at {}",
            world.now()
        );
        assert_eq!(world.gold_of(family), EVERY_GRAM);
    };

    // Before the end.
    world.set_clock(END - 1);
    leaves_with_every_gram(&plans[0]);

    // With a knock open, and right after the shop answers one.
    world.set_clock(END);
    world.assert_knocks(&plans[1].0, plans[1].1, ANSWER_SECS);
    world.assert_knocks(&plans[2].0, plans[2].1, ANSWER_SECS);
    leaves_with_every_gram(&plans[1]);
    world.set_clock(END + 1);
    world.assert_answers(&plans[2].0, plans[2].1);
    leaves_with_every_gram(&plans[2]);

    // After the shop releases the bonus and empties its free pool.
    world.set_clock(CLOSE);
    assert_eq!(world.assert_releases(&plans[3].0, plans[3].1), BONUS);
    let free = world.plan().get_shop(&shop).free;
    world.plan().mock_all_auths().withdraw_pool(&shop, &free);
    leaves_with_every_gram(&plans[3]);

    // Twenty days later, with the bonus never released.
    world.set_clock(CLOSE + 20 * DAY);
    leaves_with_every_gram(&plans[4]);

    // Four bonuses were withdrawn; the last plan's came back at its leaving.
    assert_eq!(world.gold_of(&shop), 4 * BONUS);
    assert_eq!(world.plan().get_shop(&shop).free, BONUS);
    assert_eq!(world.plan().totals().owed, 0);
    world.assert_books(&plans, &[shop]);
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Act {
    Leave,
    Collect,
    Knock,
    Answer,
    Claim,
    Release,
}

/// Plays `path`, each act at its own second, on a new plan with `payments`
/// of its three months paid, each within its own month, until the plan is
/// closed. Each act is checked
/// in full as it happens. Then every write that names the plan must be
/// refused, and every gram of the savings and the bonus must sit in exactly
/// one place: with the family, with the shop, or in the shop's free pool.
fn settle(payments: u32, path: &[(u64, Act)]) {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let (family, id) = world.family_with_plan(&shop, &bonus_terms());
    let saved = world.pay_months(&family, id, payments);
    let full = payments == 3;
    let holders = [&family, &shop, &world.plan];
    let mut released = false;

    for (at, act) in path {
        world.set_clock(*at);
        match act {
            Act::Leave => assert_eq!(world.leave(&family, id), Ok(saved)),
            Act::Collect => {
                let bonus = if full && !released { BONUS } else { 0 };
                assert_eq!(world.assert_collects(&family, id), saved + bonus);
            }
            Act::Knock => {
                world.assert_knocks(&family, id, ANSWER_SECS);
            }
            Act::Answer => world.assert_answers(&family, id),
            Act::Claim => assert_eq!(world.assert_claims(&family, id), saved + BONUS),
            Act::Release => {
                assert_eq!(world.assert_releases(&family, id), BONUS);
                released = true;
            }
        }
    }
    let case = format!("{payments} payments, {path:?}");
    assert!(!world.plan().get_plan(&family, &id).open, "{case}");

    world.assert_refused(&holders, Error::PlanClosed, || world.pay(&family, id));
    world.assert_refused(&holders, Error::PlanClosed, || world.leave(&family, id));
    for grams in [saved, saved + BONUS] {
        world.assert_refused(&holders, Error::PlanClosed, || {
            world.collect(&family, id, grams)
        });
    }
    world.assert_refused(&holders, Error::PlanClosed, || world.knock(&family, id));
    world.assert_refused(&holders, Error::PlanClosed, || world.answer(&family, id));
    world.assert_refused(&holders, Error::PlanClosed, || {
        world.claim_missed(&family, id)
    });
    world.assert_refused(&holders, Error::PlanClosed, || {
        world.release_bonus(&family, id)
    });

    let (_, last) = path.last().unwrap();
    let to_shop_with_gold = if full && !released { BONUS } else { 0 };
    let (family_gets, shop_gets) = match last {
        Act::Leave => (saved, 0),
        Act::Collect => (0, saved + to_shop_with_gold),
        Act::Claim => (saved + BONUS, 0),
        other => panic!("{other:?} does not close a plan"),
    };
    let pool = world.plan().get_shop(&shop);
    assert_eq!(world.gold_of(&family), family_gets, "{case}");
    assert_eq!(world.gold_of(&shop), shop_gets, "{case}");
    assert_eq!(
        (pool.reserved, pool.owed, pool.open_plans),
        (0, 0, 0),
        "{case}"
    );
    assert_eq!(family_gets + shop_gets + pool.free, saved + BONUS, "{case}");
    assert_eq!(
        world.plan().totals(),
        Totals {
            owed: 0,
            pooled: pool.free,
            held: pool.free,
        },
        "{case}"
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C2, C3, C4
#[test]
fn no_order_of_calls_pays_one_gram_twice() {
    use Act::*;
    let early = START_TIME + 150;
    let w = ANSWER_SECS;
    let mut played = 0;
    for payments in 0..=3 {
        // With a month missing, the bonus is free from the second that
        // month is over.
        let release_from = if payments == 3 {
            CLOSE
        } else {
            START_TIME + 60 * (u64::from(payments) + 1)
        };
        let mut paths = vec![
            vec![(early, Leave)],
            vec![(release_from, Release), (release_from + 1, Leave)],
        ];
        if payments > 0 {
            paths.extend([
                vec![(early, Collect)],
                vec![(release_from, Release), (release_from + 1, Collect)],
                vec![(release_from, Release), (release_from, Collect)],
            ]);
        }
        if payments == 3 {
            paths.extend([
                vec![(END, Knock), (END + 1, Leave)],
                vec![(END, Knock), (END + 1, Collect)],
                vec![(END, Knock), (END + w, Claim)],
                vec![
                    (END, Knock),
                    (END + w - 1, Answer),
                    (CLOSE, Release),
                    (CLOSE, Collect),
                ],
                vec![
                    (END, Knock),
                    (END + 1, Answer),
                    (CLOSE, Release),
                    (CLOSE + 1, Leave),
                ],
                vec![
                    (END, Knock),
                    (END + 1, Answer),
                    (END + 2, Knock),
                    (END + 2 + w, Claim),
                ],
                vec![(END, Knock), (END + 1, Answer), (CLOSE + 5, Leave)],
                vec![(END, Knock), (END + 1, Answer), (END + 10, Collect)],
                vec![
                    (CLOSE - 1, Knock),
                    (CLOSE + w - 2, Answer),
                    (CLOSE + 2 * w - 2, Release),
                    (CLOSE + 2 * w - 2, Leave),
                ],
            ]);
        }
        for path in &paths {
            settle(payments, path);
            played += 1;
        }
    }
    assert_eq!(played, 26);
}
