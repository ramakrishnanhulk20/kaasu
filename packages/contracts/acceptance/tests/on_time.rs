//! Paying on time: month k runs from `start + (k - 1) * period` up to, and
//! not including, `start + k * period`. A payment made within its month
//! keeps the bonus. A payment made later still buys every gram, but the
//! bonus goes back to the shop's free pool in the same call, for good. With
//! a month missing, the shop may take the bonus back from the second that
//! month is over, never while it can still be paid on time. Months of 5
//! seconds, 2 minutes and 30 days.
//!
//! Not covered here: the rest of paying (pay.rs), collection day once every
//! month is paid (knock.rs, collect.rs), random sequences (books.rs), a
//! month in which no fresh price exists, so that nobody can pay on time
//! (written down as a known limit, not defended), a crowded network at the
//! end of a month, and every single second of a 30-day month (the shop's
//! attempts are swept second by second near each month's edges and hourly
//! in between).

use acceptance::{
    collection::month_end, refusal, terms, World, LIVE_ROUND, ONE_DOLLAR, ROUND_SECS, START_TIME,
};
use plan::{Error, Paid, Shop, MAX_MONTHS, MAX_PAYOUT};
use soroban_sdk::{events::Event, testutils::Events, Address, IntoVal, Symbol};

const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;
const FIFTY_DOLLARS: i128 = 50 * ONE_DOLLAR;

/// What 100 dollars buys at the live price, worked out by hand in desk.rs.
const HUNDRED_DOLLARS_OF_GOLD: i128 = 8_710_840;

const ONE_GRAM: i128 = 10_000_000;
const BONUS: i128 = 2 * ONE_GRAM;

const FIVE_SECONDS: u64 = 5;
const TWO_MINUTES: u64 = 120;
const THIRTY_DAYS: u64 = 30 * 24 * 60 * 60;
const PERIODS: [u64; 3] = [FIVE_SECONDS, TWO_MINUTES, THIRTY_DAYS];

/// The time a shop has to answer a knock: a quarter month, at least 30
/// seconds.
fn answer_secs(period: u64) -> u64 {
    (period / 4).max(30)
}

type PlanId = (Address, u32);

/// New families at `shop`, each with a plan opened now on `months` months
/// of `period` seconds, a bonus of `BONUS` and `monthly` dollars a month.
fn plans<const N: usize>(
    world: &World,
    shop: &Address,
    months: u32,
    period: u64,
    monthly: i128,
) -> [PlanId; N] {
    std::array::from_fn(|_| world.family_with_plan(shop, &terms(monthly, months, period, BONUS)))
}

/// Pays the first `count` months of each plan, each in its own month.
fn pay_first_months(world: &World, plans: &[&PlanId], count: u32) {
    let paying: Vec<(&Address, u32, u32)> = plans
        .iter()
        .map(|(family, id)| (family, *id, count))
        .collect();
    world.pay_on_time(&paying);
}

fn bonus_of(world: &World, (family, id): &PlanId) -> i128 {
    world.plan().get_plan(family, id).bonus
}

/// Pays `month` of the family's plan with every signature allowed and
/// returns the network's own error on refusal, so the desk's refusals show
/// too.
fn raw_pay(world: &World, (family, id): &PlanId, month: u32) -> Result<i128, soroban_sdk::Error> {
    let env = &world.env;
    env.mock_all_auths();
    let outcome = env.try_invoke_contract::<i128, soroban_sdk::Error>(
        &world.plan,
        &Symbol::new(env, "pay"),
        (family.clone(), *id, month, 1_i128).into_val(env),
    );
    env.set_auths(&[]);
    match outcome {
        Ok(Ok(grams)) => Ok(grams),
        Err(Ok(error)) => Err(error),
        other => panic!("pay crashed: {other:?}"),
    }
}

/// For month 1, month 6 and month 10 of 11-month plans: one plan pays the
/// month in its first second and another in its last, and both keep the
/// bonus; a third pays one second later, gets the month's gold in full, and
/// its bonus is back in the shop's free pool in the same call, with `Paid`
/// and then `BonusReleased`. Month 10 is the last month a payment can be
/// late in. In month 11 the first and last second keep the bonus too, and
/// one second later the plan is over: the payment is refused and changes
/// nothing, and the shop may take the bonus back from that second.
fn the_bonus_stays_to_the_last_second_of_each_month(period: u64) {
    for month in [1, 6, MAX_MONTHS - 1, MAX_MONTHS] {
        let world = World::new();
        let shop = world.shop_with_pool(3 * BONUS);
        let [first, last, late] = plans(&world, &shop, MAX_MONTHS, period, FIFTY_DOLLARS);
        pay_first_months(&world, &[&first, &last, &late], month - 1);
        let opened = world.plan().get_plan(&first.0, &first.1);
        let begins = month_end(&opened, month - 1);
        let ends = month_end(&opened, month);
        let case = format!("month {month} of {period} seconds");
        let fifty_dollars_of_gold = world.desk().quote(&FIFTY_DOLLARS).grams;

        world.move_to(begins);
        assert_eq!(world.assert_pays(&first.0, first.1), fifty_dollars_of_gold);
        assert_eq!(bonus_of(&world, &first), BONUS, "{case}, first second");

        world.move_to(ends - 1);
        assert_eq!(world.assert_pays(&last.0, last.1), fifty_dollars_of_gold);
        assert_eq!(bonus_of(&world, &last), BONUS, "{case}, last second");

        world.move_to(ends);
        let saved = i128::from(month) * fifty_dollars_of_gold;
        let late_saved = if month == MAX_MONTHS {
            let holders = [&first.0, &last.0, &late.0, &shop, &world.plan];
            world.assert_refused(&holders, Error::PaymentsOver, || world.pay(&late.0, late.1));
            assert_eq!(bonus_of(&world, &late), BONUS, "{case}");
            assert_eq!(world.assert_releases(&late.0, late.1), BONUS);
            saved - fifty_dollars_of_gold
        } else {
            assert_eq!(world.assert_pays(&late.0, late.1), fifty_dollars_of_gold);
            assert_eq!(bonus_of(&world, &late), 0, "{case}, one second late");
            saved
        };
        assert_eq!(world.plan().get_plan(&late.0, &late.1).grams, late_saved);
        assert_eq!(
            world.plan().get_shop(&shop),
            Shop {
                free: BONUS,
                reserved: 2 * BONUS,
                owed: 2 * saved + late_saved,
                open_plans: 3,
            },
            "{case}"
        );
        world.assert_books(&[first, last, late], &[shop]);
    }
}

// C4, C6, C14
#[test]
fn the_bonus_stays_to_the_last_second_of_each_5_second_month() {
    the_bonus_stays_to_the_last_second_of_each_month(FIVE_SECONDS);
}

// C4, C6, C14
#[test]
fn the_bonus_stays_to_the_last_second_of_each_2_minute_month() {
    the_bonus_stays_to_the_last_second_of_each_month(TWO_MINUTES);
}

// C4, C6, C14
#[test]
fn the_bonus_stays_to_the_last_second_of_each_30_day_month() {
    the_bonus_stays_to_the_last_second_of_each_month(THIRTY_DAYS);
}

// C4, C14
#[test]
fn one_late_month_loses_the_bonus_for_good_even_when_every_later_month_is_on_time() {
    for period in PERIODS {
        let world = World::new();
        let shop = world.shop_with_pool(3 * BONUS);
        // The first misses month 1, the second month 2, the third none.
        let [first_late, second_late, on_time] = plans(&world, &shop, 4, period, HUNDRED_DOLLARS);
        let opened = world.plan().get_plan(&on_time.0, &on_time.1);
        let begins = |month: u32| month_end(&opened, month - 1);
        let holders = [
            &first_late.0,
            &second_late.0,
            &on_time.0,
            &shop,
            &world.plan,
        ];

        world.assert_pays(&on_time.0, on_time.1);
        world.assert_pays(&second_late.0, second_late.1);
        world.move_to(begins(2));
        for (family, id) in [&first_late, &first_late, &on_time] {
            world.assert_pays(family, *id);
        }
        assert_eq!(bonus_of(&world, &first_late), 0, "{period}");
        world.move_to(begins(3));
        for (family, id) in [&second_late, &second_late, &first_late, &on_time] {
            world.assert_pays(family, *id);
        }
        assert_eq!(bonus_of(&world, &second_late), 0, "{period}");
        world.move_to(begins(4));
        for (family, id) in [&first_late, &second_late, &on_time] {
            world.assert_pays(family, *id);
            assert_eq!(world.plan().get_plan(family, id).paid, 4);
        }
        assert_eq!(bonus_of(&world, &first_late), 0, "{period}");
        assert_eq!(bonus_of(&world, &second_late), 0, "{period}");
        assert_eq!(bonus_of(&world, &on_time), BONUS, "{period}");

        // At the end only the plan paid on time every month can knock, and
        // the two late plans pay out their savings alone.
        world.move_to(month_end(&opened, 4));
        for (family, id) in [&first_late, &second_late] {
            world.assert_refused(&holders, Error::NoBonus, || world.knock(family, *id));
            world.assert_refused(&holders, Error::NoBonus, || {
                world.release_bonus(family, *id)
            });
            assert_eq!(
                world.assert_collects(family, *id),
                4 * HUNDRED_DOLLARS_OF_GOLD
            );
        }
        assert!(world.knock(&on_time.0, on_time.1).is_ok());
        assert_eq!(
            world.assert_collects(&on_time.0, on_time.1),
            4 * HUNDRED_DOLLARS_OF_GOLD + BONUS
        );
        assert_eq!(world.plan().get_shop(&shop).free, 2 * BONUS);
        world.assert_books(&[first_late, second_late, on_time], &[shop]);
    }
}

// C4, C6
#[test]
fn a_late_payment_after_the_shop_took_the_bonus_back_publishes_no_second_release() {
    for period in PERIODS {
        let world = World::new();
        let env = &world.env;
        let shop = world.shop_with_pool(BONUS);
        let [plan] = plans(&world, &shop, 3, period, HUNDRED_DOLLARS);
        let (family, id) = &plan;
        let opened = world.plan().get_plan(family, id);

        world.move_to(month_end(&opened, 1));
        assert_eq!(world.assert_releases(family, *id), BONUS);
        let pool = world.plan().get_shop(&shop);

        let grams = world.plan().mock_all_auths().pay(family, id, &1, &1);
        let paid = Paid {
            family: family.clone(),
            plan: *id,
            usd: HUNDRED_DOLLARS,
            grams,
            paid: 1,
            saved: grams,
        };
        assert_eq!(
            env.events().all().filter_by_contract(&world.plan),
            [paid.to_xdr(env, &world.plan)],
            "{period}"
        );
        assert_eq!(grams, HUNDRED_DOLLARS_OF_GOLD);
        assert_eq!(bonus_of(&world, &plan), 0);
        assert_eq!(
            world.plan().get_shop(&shop),
            Shop {
                owed: pool.owed + grams,
                ..pool
            }
        );
        world.assert_books(std::slice::from_ref(&plan), &[shop]);
    }
}

/// A late payment the desk or the plan refuses changes nothing, the
/// reserved bonus included.
fn a_refused_late_payment_leaves_the_bonus_where_it_is(period: u64) {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [plan] = plans(&world, &shop, MAX_MONTHS, period, HUNDRED_DOLLARS);
    let holders = [&plan.0, &shop, &world.plan];
    let opened = world.plan().get_plan(&plan.0, &plan.1);
    let mut late = month_end(&opened, 1);

    // Month 1 is over and the price has not moved since: it is stale. A
    // plan of 5-second months is over long before a price can go stale.
    let stale = late.max(LIVE_ROUND + 901);
    if period > FIVE_SECONDS {
        assert!(stale < month_end(&opened, MAX_MONTHS));
        late = stale;
        world.set_clock(late);
        let before = world.snapshot(&holders);
        assert_eq!(
            raw_pay(&world, &plan, 1),
            Err(refusal(gold_desk::Error::StalePrice as u32)),
            "{period}"
        );
        assert_eq!(world.snapshot(&holders), before);
    } else {
        assert!(stale >= month_end(&opened, MAX_MONTHS));
    }

    // With a fresh price, a month that is not the next one.
    world.move_to(late);
    let before = world.snapshot(&holders);
    for month in [0, 2, MAX_MONTHS] {
        assert_eq!(
            raw_pay(&world, &plan, month),
            Err(refusal(Error::WrongMonth as u32)),
            "{period}, month {month}"
        );
        assert_eq!(world.snapshot(&holders), before);
    }
    assert_eq!(bonus_of(&world, &plan), BONUS);
    assert_eq!(world.plan().get_shop(&shop).reserved, BONUS);
}

// C4, C23
#[test]
fn a_late_payment_for_the_wrong_month_leaves_the_bonus_in_5_second_months() {
    a_refused_late_payment_leaves_the_bonus_where_it_is(FIVE_SECONDS);
}

// C4, C5, C23
#[test]
fn a_late_payment_refused_by_the_desk_or_for_the_wrong_month_leaves_the_bonus_in_2_minute_months() {
    a_refused_late_payment_leaves_the_bonus_where_it_is(TWO_MINUTES);
}

// C4, C5, C23
#[test]
fn a_late_payment_refused_by_the_desk_or_for_the_wrong_month_leaves_the_bonus_in_30_day_months() {
    a_refused_late_payment_leaves_the_bonus_where_it_is(THIRTY_DAYS);
}

/// 0.000000004 dollars an ounce. Above zero, so the desk sells at it.
const BROKEN_PRICE: i128 = 400_000;

/// 1_000_000_000 * 311_034_768 * 10^7 / 400_000, what 100 dollars buy at it.
const GRAMS_AT_BROKEN_PRICE: i128 = 7_775_869_200_000_000_000;

// C4, C24
#[test]
fn the_limit_counts_the_bonus_left_after_a_late_payment() {
    let world = World::new();
    let now = world.now();
    world
        .oracle()
        .set_price(&BROKEN_PRICE, &(now - now % ROUND_SECS));
    let room = MAX_PAYOUT - GRAMS_AT_BROKEN_PRICE;

    // Too much even without the bonus: refused, and the bonus stays.
    let small = world.shop_with_pool(ONE_GRAM);
    let (family, id) = world.family_with_plan(&small, &terms(HUNDRED_DOLLARS, 3, 60, ONE_GRAM));
    assert_eq!(world.pay(&family, id), Ok(GRAMS_AT_BROKEN_PRICE));
    world.move_to(START_TIME + 120);
    let holders = [&family, &small, &world.plan];
    let before = world.snapshot(&holders);
    assert_eq!(
        raw_pay(&world, &(family.clone(), id), 2),
        Err(refusal(Error::TooMuchGold as u32))
    );
    assert_eq!(world.snapshot(&holders), before);
    assert_eq!(world.plan().get_plan(&family, &id).bonus, ONE_GRAM);

    // Too much only with the bonus: refused on time, accepted late, when
    // the bonus has gone back to the shop.
    let large = world.shop_with_pool(room + 1);
    let (family, id) = world.family_with_plan(&large, &terms(HUNDRED_DOLLARS, 3, 60, room + 1));
    let holders = [&family, &large, &world.plan];
    world.assert_refused(&holders, Error::TooMuchGold, || world.pay(&family, id));
    let opened = world.plan().get_plan(&family, &id);
    world.move_to(month_end(&opened, 1));
    assert_eq!(world.assert_pays(&family, id), GRAMS_AT_BROKEN_PRICE);
    assert_eq!(world.plan().get_plan(&family, &id).bonus, 0);
    assert_eq!(world.plan().get_shop(&large).free, room + 1);
}

// C4, C14
#[test]
fn the_auditors_plan_paid_at_the_end_keeps_every_gram_and_no_bonus() {
    let world = World::new();
    let half_gram = ONE_GRAM / 2;
    let shop = world.shop_with_pool(half_gram);
    let (family, id) = world.family_with_plan(&shop, &terms(HUNDRED_DOLLARS, 3, 30, half_gram));
    let holders = [&family, &shop, &world.plan];
    let at = |second: u64| world.move_to(START_TIME + second);

    // Nothing for two months, then all three in the third.
    at(65);
    assert_eq!(world.assert_pays(&family, id), HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.plan().get_shop(&shop).free, half_gram);
    at(70);
    assert_eq!(world.assert_pays(&family, id), HUNDRED_DOLLARS_OF_GOLD);
    at(80);
    assert_eq!(world.assert_pays(&family, id), HUNDRED_DOLLARS_OF_GOLD);
    at(95);
    world.assert_refused(&holders, Error::NoBonus, || world.knock(&family, id));
    world.assert_refused(&holders, Error::NoBonus, || {
        world.release_bonus(&family, id)
    });
    at(130);
    world.assert_refused(&holders, Error::NoKnock, || world.claim_missed(&family, id));

    assert_eq!(world.leave(&family, id), Ok(3 * HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(world.gold_of(&family), 3 * HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: half_gram,
            reserved: 0,
            owed: 0,
            open_plans: 0,
        }
    );
    world.assert_books(&[(family, id)], &[shop]);
}

/// The seconds at which the shop tries to take the bonus back, from the
/// plan's start to its end: every second, or for long months every second
/// of the first and last minute of each month and every hour in between.
fn every_try(start: u64, months: u32, period: u64) -> Vec<u64> {
    let end = start + u64::from(months) * period;
    if period <= TWO_MINUTES {
        return (start..end).collect();
    }
    let mut seconds = std::collections::BTreeSet::new();
    for month in 0..u64::from(months) {
        let begins = start + month * period;
        seconds.extend(begins..begins + 60);
        seconds.extend((begins..begins + period).step_by(3_600));
        seconds.extend(begins + period - 60..begins + period);
    }
    seconds.into_iter().collect()
}

/// The family pays each month in its last second; the shop asks for the
/// bonus back at every try, and again right after each payment. Every ask
/// is refused, and at the end the family still knocks and, unanswered,
/// claims its grams with the bonus.
fn a_family_on_time_every_month_keeps_its_bonus_against_a_grasping_shop(period: u64) {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [plan] = plans(&world, &shop, 3, period, HUNDRED_DOLLARS);
    let (family, id) = &plan;
    let holders = [family, &shop, &world.plan];
    let opened = world.plan().get_plan(family, id);
    let refused = || {
        world.assert_refused(&holders, Error::TooEarly, || {
            world.release_bonus(family, *id)
        })
    };

    for second in every_try(opened.start, 3, period) {
        world.set_clock(second);
        refused();
        let month = world.plan().get_plan(family, id).paid + 1;
        if second == month_end(&opened, month) - 1 {
            world.move_to(second);
            world.assert_pays(family, *id);
            refused();
        }
    }
    assert_eq!(world.plan().get_plan(family, id).paid, 3);
    assert_eq!(bonus_of(&world, &plan), BONUS);

    let end = month_end(&opened, 3);
    let w = answer_secs(period);
    world.set_clock(end);
    world.assert_knocks(family, *id, w);
    world.set_clock(end + w);
    assert_eq!(
        world.assert_claims(family, *id),
        3 * HUNDRED_DOLLARS_OF_GOLD + BONUS
    );
    world.assert_books(std::slice::from_ref(&plan), &[shop]);
}

// C6, C14
#[test]
fn a_family_on_time_every_5_second_month_keeps_its_bonus_against_a_shop_asking_every_second() {
    a_family_on_time_every_month_keeps_its_bonus_against_a_grasping_shop(FIVE_SECONDS);
}

// C6, C14
#[test]
fn a_family_on_time_every_2_minute_month_keeps_its_bonus_against_a_shop_asking_every_second() {
    a_family_on_time_every_month_keeps_its_bonus_against_a_grasping_shop(TWO_MINUTES);
}

// C6, C14
#[test]
fn a_family_on_time_every_30_day_month_keeps_its_bonus_against_a_shop_asking_at_every_edge() {
    a_family_on_time_every_month_keeps_its_bonus_against_a_grasping_shop(THIRTY_DAYS);
}

/// For month 1, month 2 and the last month of 3-month plans that pay every
/// month before it on time and then miss it: the shop's release is refused
/// in that month's last second, accepted at the second it is over, and
/// accepted after.
fn a_missed_month_frees_the_bonus_the_second_it_is_over(period: u64) {
    for month in [1, 2, 3] {
        let world = World::new();
        let shop = world.shop_with_pool(2 * BONUS);
        let [at_once, later] = plans(&world, &shop, 3, period, HUNDRED_DOLLARS);
        pay_first_months(&world, &[&at_once, &later], month - 1);
        let holders = [&at_once.0, &later.0, &shop, &world.plan];
        let ends = month_end(&world.plan().get_plan(&at_once.0, &at_once.1), month);

        world.set_clock(ends - 1);
        for (family, id) in [&at_once, &later] {
            world.assert_refused(&holders, Error::TooEarly, || {
                world.release_bonus(family, *id)
            });
        }
        world.set_clock(ends);
        assert_eq!(world.assert_releases(&at_once.0, at_once.1), BONUS);
        world.set_clock(ends + 1);
        assert_eq!(world.assert_releases(&later.0, later.1), BONUS);
        assert_eq!(world.plan().get_shop(&shop).free, 2 * BONUS);
        world.assert_books(&[at_once, later], &[shop]);
    }
}

// C4, C6
#[test]
fn a_missed_5_second_month_frees_the_bonus_the_second_it_is_over() {
    a_missed_month_frees_the_bonus_the_second_it_is_over(FIVE_SECONDS);
}

// C4, C6
#[test]
fn a_missed_2_minute_month_frees_the_bonus_the_second_it_is_over() {
    a_missed_month_frees_the_bonus_the_second_it_is_over(TWO_MINUTES);
}

// C4, C6
#[test]
fn a_missed_30_day_month_frees_the_bonus_the_second_it_is_over() {
    a_missed_month_frees_the_bonus_the_second_it_is_over(THIRTY_DAYS);
}

/// Around the end of month 1, month 2 and the last month of 3-month plans,
/// two plans in the same state meet each second: one pays the month, the
/// other's shop asks for its bonus. In every second exactly one of the two
/// wins: the payment keeps the bonus up to the month's last second, and the
/// release is accepted only from the second after it. After the last month
/// a payment is refused outright.
fn an_on_time_payment_and_a_release_never_share_a_second(period: u64) {
    for month in [1, 2, 3] {
        let world = World::new();
        let shop = world.shop_with_pool(8 * BONUS);
        let pairs: [[PlanId; 2]; 4] =
            std::array::from_fn(|_| plans(&world, &shop, 3, period, HUNDRED_DOLLARS));
        let all: Vec<&PlanId> = pairs.iter().flatten().collect();
        pay_first_months(&world, &all, month - 1);
        let opened = world.plan().get_plan(&all[0].0, &all[0].1);
        let ends = month_end(&opened, month);

        for ([payer, asked], second) in pairs.iter().zip(ends - 2..) {
            world.move_to(second);
            let kept = if second < month_end(&opened, 3) {
                world.assert_pays(&payer.0, payer.1);
                bonus_of(&world, payer) == BONUS
            } else {
                assert_eq!(world.pay(&payer.0, payer.1), Err(Error::PaymentsOver));
                false
            };
            let released = world.release_bonus(&asked.0, asked.1);
            let case = format!("month {month} of {period} seconds, {second} against {ends}");
            assert_eq!(kept, second < ends, "{case}");
            assert_eq!(
                released,
                if second < ends {
                    Err(Error::TooEarly)
                } else {
                    Ok(BONUS)
                },
                "{case}"
            );
        }
        let plans: Vec<PlanId> = all.into_iter().cloned().collect();
        world.assert_books(&plans, &[shop]);
    }
}

// C6
#[test]
fn an_on_time_payment_and_a_release_never_share_a_second_in_5_second_months() {
    an_on_time_payment_and_a_release_never_share_a_second(FIVE_SECONDS);
}

// C6
#[test]
fn an_on_time_payment_and_a_release_never_share_a_second_in_2_minute_months() {
    an_on_time_payment_and_a_release_never_share_a_second(TWO_MINUTES);
}

// C6
#[test]
fn an_on_time_payment_and_a_release_never_share_a_second_in_30_day_months() {
    an_on_time_payment_and_a_release_never_share_a_second(THIRTY_DAYS);
}
