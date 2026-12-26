//! Collecting: on collection day the family takes its jewellery, and both
//! sides sign one call that closes the plan and sends its gold to the shop,
//! with the bonus only when every month was paid within its own month.
//!
//! Not covered here: knocks, answers, claims and releases on their own
//! (knock.rs), long runs of good and bad faith (good_and_bad_faith.rs),
//! random sequences (books.rs), a family or shop that is a contract with its
//! own signature rules, an account too short of XLM to open a gold line, a
//! gold line that is full or frozen, the jewellery itself, and what
//! collecting costs on the network.

use acceptance::{
    call_signed, missing_signature, refusal, terms, PlanKey, World, ONE_DOLLAR,
    RENEW_AFTER_LEDGERS, START_TIME,
};
use plan::{Error, Shop, Terms};
use soroban_sdk::{
    symbol_short,
    testutils::{AuthorizedFunction, AuthorizedInvocation, MockAuth, MockAuthInvoke},
    xdr, Address, IntoVal, Val, Vec,
};

const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;

/// What 100 dollars buys at the live price, worked out by hand in desk.rs.
const HUNDRED_DOLLARS_OF_GOLD: i128 = 8_710_840;

const ONE_GRAM: i128 = 10_000_000;
const BONUS: i128 = 2 * ONE_GRAM;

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

/// New families, one per entry, each with a plan opened now at the entry's
/// shop on `bonus_terms`, each making the entry's number of payments, every
/// one within its own month. The clock then stands at the third month's
/// first second. Call it at the start time.
fn paid_plans<const N: usize>(world: &World, entries: [(&Address, u32); N]) -> [(Address, u32); N] {
    assert_eq!(world.now(), START_TIME);
    let plans = entries.map(|(shop, _)| world.family_with_plan(shop, &bonus_terms()));
    let paying: std::vec::Vec<(&Address, u32, u32)> = plans
        .iter()
        .zip(entries)
        .map(|((family, id), (_, payments))| (family, *id, payments))
        .collect();
    world.pay_on_time(&paying);
    world.move_to(START_TIME + 120);
    plans
}

// C2, C3, C4
#[test]
fn the_payout_is_the_grams_saved_plus_the_bonus_only_when_every_month_was_paid() {
    let world = World::new();
    let shop = world.shop_with_pool(4 * BONUS);
    let families: std::vec::Vec<(Address, u32)> = (0..4)
        .map(|_| world.family_with_plan(&shop, &bonus_terms()))
        .collect();
    let paying: std::vec::Vec<(&Address, u32, u32)> = families
        .iter()
        .enumerate()
        .map(|(payments, (family, id))| (family, *id, payments as u32))
        .collect();
    world.pay_on_time(&paying);
    world.move_to(START_TIME + 120);
    let books = || world.assert_books(&families, std::slice::from_ref(&shop));
    books();

    let payouts = [
        0,
        HUNDRED_DOLLARS_OF_GOLD,
        2 * HUNDRED_DOLLARS_OF_GOLD,
        3 * HUNDRED_DOLLARS_OF_GOLD + BONUS,
    ];
    for (payments, (family, id)) in families.iter().enumerate() {
        let holders = [family, &shop, &world.plan];
        let payout = payouts[payments];
        if payout == 0 {
            for grams in [0, 1, -1, BONUS, i128::MIN] {
                world.assert_refused(&holders, Error::NothingSaved, || {
                    world.collect(family, *id, grams)
                });
            }
            assert_eq!(world.leave(family, *id), Ok(0));
            continue;
        }
        // One unit more or less, nothing, a negative figure, and the
        // payout under the other rule for the bonus are all refused.
        let other_rule = if payments == 3 {
            payout - BONUS
        } else {
            payout + BONUS
        };
        for grams in [
            payout - 1,
            payout + 1,
            0,
            -payout,
            i128::MIN,
            i128::MAX,
            other_rule,
        ] {
            world.assert_refused(&holders, Error::WrongAmount, || {
                world.collect(family, *id, grams)
            });
        }
        assert_eq!(world.assert_collects(family, *id), payout, "{payments}");
        books();
    }

    assert_eq!(world.gold_of(&shop), 6 * HUNDRED_DOLLARS_OF_GOLD + BONUS);
    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 3 * BONUS,
            reserved: 0,
            owed: 0,
            open_plans: 0,
        }
    );
    assert_eq!(world.gold_of(&world.plan), 3 * BONUS);
    for (family, _) in &families {
        assert_eq!(world.gold_of(family), 0);
    }
    books();
}

// C3, C4
#[test]
fn a_released_bonus_is_never_paid_out_again() {
    let world = World::new();
    let shop = world.shop_with_pool(2 * BONUS);
    let [(full, full_id), (short, short_id)] = paid_plans(&world, [(&shop, 3), (&shop, 1)]);
    let plans = [(full.clone(), full_id), (short.clone(), short_id)];
    let holders = [&full, &short, &shop, &world.plan];

    // Months missing: the bonus can be released from the second the first
    // unpaid month is over, here the second month, long before the end.
    assert_eq!(world.now(), START_TIME + 120);
    assert_eq!(world.assert_releases(&short, short_id), BONUS);
    world.assert_refused(&holders, Error::WrongAmount, || {
        world.collect(&short, short_id, HUNDRED_DOLLARS_OF_GOLD + BONUS)
    });
    assert_eq!(
        world.assert_collects(&short, short_id),
        HUNDRED_DOLLARS_OF_GOLD
    );

    // Every month paid: from the close of collection.
    world.move_to(CLOSE);
    assert_eq!(world.assert_releases(&full, full_id), BONUS);
    world.assert_refused(&holders, Error::WrongAmount, || {
        world.collect(&full, full_id, 3 * HUNDRED_DOLLARS_OF_GOLD + BONUS)
    });
    assert_eq!(
        world.assert_collects(&full, full_id),
        3 * HUNDRED_DOLLARS_OF_GOLD
    );

    assert_eq!(world.gold_of(&shop), 4 * HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.plan().get_shop(&shop).free, 2 * BONUS);
    assert_eq!(world.gold_of(&world.plan), 2 * BONUS);
    world.assert_books(&plans, &[shop]);
}

// C3, C9
#[test]
fn a_plan_with_nothing_saved_cannot_be_collected_on_any_day() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let (with_bonus, with_bonus_id) = world.family_with_plan(&shop, &bonus_terms());
    let (no_bonus, no_bonus_id) = world.family_with_plan(&shop, &terms(HUNDRED_DOLLARS, 3, 60, 0));
    let holders = [&with_bonus, &no_bonus, &shop, &world.plan];
    let nothing_saved = |family: &Address, id: u32| {
        for grams in [0, 1, -1, BONUS] {
            world.assert_refused(&holders, Error::NothingSaved, || {
                world.collect(family, id, grams)
            });
        }
    };

    for at in [START_TIME, END - 1, END, CLOSE] {
        world.move_to(at);
        nothing_saved(&with_bonus, with_bonus_id);
        nothing_saved(&no_bonus, no_bonus_id);
    }
    assert_eq!(world.assert_releases(&with_bonus, with_bonus_id), BONUS);
    nothing_saved(&with_bonus, with_bonus_id);

    assert_eq!(world.leave(&with_bonus, with_bonus_id), Ok(0));
    assert_eq!(world.leave(&no_bonus, no_bonus_id), Ok(0));
    world.assert_books(
        &[(with_bonus, with_bonus_id), (no_bonus, no_bonus_id)],
        &[shop],
    );
}

// C6, C11
#[test]
fn collecting_is_accepted_from_the_first_second_to_long_after_the_end() {
    let world = World::new();
    let shop = world.shop_with_pool(4 * BONUS);
    let (first, first_id) = world.family_with_plan(&shop, &bonus_terms());
    world.pay_months(&first, first_id, 1);
    let mut plans = vec![(first.clone(), first_id)];

    // The plan's first second, with months still to come.
    assert_eq!(
        world.assert_collects(&first, first_id),
        HUNDRED_DOLLARS_OF_GOLD
    );

    // Every month paid on time, then collected one second before the end, at
    // it, after it, and twenty days after the close, with the bonus still
    // reserved each time.
    let full = paid_plans(&world, [(&shop, 3); 4]);
    plans.extend(full.iter().cloned());
    for ((family, id), at) in full
        .iter()
        .zip([END - 1, END, END + 1, CLOSE + 20 * 24 * 60 * 60])
    {
        world.move_to(at);
        assert_eq!(
            world.assert_collects(family, *id),
            3 * HUNDRED_DOLLARS_OF_GOLD + BONUS,
            "at {at}"
        );
    }
    // The first plan's bonus went back to the pool and was promised again;
    // the four full plans took theirs along.
    assert_eq!(world.plan().get_shop(&shop).free, 0);
    assert_eq!(
        world.gold_of(&shop),
        13 * HUNDRED_DOLLARS_OF_GOLD + 4 * BONUS
    );
    world.assert_books(&plans, &[shop]);
}

// C3, C11
#[test]
fn collecting_during_an_open_knock_closes_the_plan_and_ends_the_knock() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let [(family, id)] = paid_plans(&world, [(&shop, 3)]);
    let holders = [&family, &shop, &world.plan];

    world.move_to(END);
    assert_eq!(
        world.assert_knocks(&family, id, ANSWER_SECS),
        END + ANSWER_SECS
    );
    world.move_to(END + 1);
    assert_eq!(
        world.assert_collects(&family, id),
        3 * HUNDRED_DOLLARS_OF_GOLD + BONUS
    );
    assert_eq!(world.plan().get_plan(&family, &id).knocked_at, 0);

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

// C1, C10
#[test]
fn a_collection_needs_both_signatures_on_the_same_three_arguments() {
    let world = World::new();
    let env = &world.env;
    let shop = world.shop_with_pool(BONUS);
    let other_shop = world.shop_with_pool(BONUS);
    let [(family, id), (other_family, other_id)] =
        paid_plans(&world, [(&shop, 3), (&other_shop, 3)]);
    let stranger = world.someone();
    let payout = 3 * HUNDRED_DOLLARS_OF_GOLD + BONUS;
    let collect_for = |who: &Address, number: u32, grams: i128| MockAuthInvoke {
        contract: &world.plan,
        fn_name: "collect",
        args: (who.clone(), number, grams).into_val(env),
        sub_invokes: &[],
    };
    let exact = collect_for(&family, id, payout);
    let one_more = collect_for(&family, id, payout + 1);
    let other_plan = collect_for(&other_family, other_id, payout);
    let strangers_own = collect_for(&stranger, id, payout);
    let by = |address, invoke| MockAuth { address, invoke };
    let args: Vec<Val> = (family.clone(), id, payout).into_val(env);
    let parties = [
        &family,
        &shop,
        &other_family,
        &other_shop,
        &stranger,
        &world.plan,
    ];
    let before = world.snapshot(&parties);

    for (case, signed) in [
        &[][..],
        &[by(&family, &exact)][..],
        &[by(&shop, &exact)][..],
        &[by(&family, &exact), by(&stranger, &exact)][..],
        &[by(&family, &exact), by(&other_shop, &exact)][..],
        &[by(&family, &exact), by(&other_family, &exact)][..],
        &[by(&stranger, &exact), by(&shop, &exact)][..],
        &[by(&other_family, &exact), by(&shop, &exact)][..],
        &[by(&family, &exact), by(&shop, &one_more)][..],
        &[by(&family, &one_more), by(&shop, &exact)][..],
        &[by(&family, &other_plan), by(&shop, &other_plan)][..],
    ]
    .into_iter()
    .enumerate()
    {
        let outcome = call_signed::<i128>(env, &world.plan, "collect", args.clone(), signed);
        assert_eq!(outcome, Err(missing_signature()), "case {case}");
        assert_eq!(world.snapshot(&parties), before, "case {case}");
    }

    // The two signing different figures fails whichever figure is called.
    let outcome = call_signed::<i128>(
        env,
        &world.plan,
        "collect",
        (family.clone(), id, payout + 1).into_val(env),
        &[by(&family, &exact), by(&shop, &one_more)],
    );
    assert_eq!(outcome, Err(missing_signature()));

    // Both signing the same wrong figure passes the signatures and meets
    // the payout rule.
    let outcome = call_signed::<i128>(
        env,
        &world.plan,
        "collect",
        (family.clone(), id, payout + 1).into_val(env),
        &[by(&family, &one_more), by(&shop, &one_more)],
    );
    assert_eq!(outcome, Err(refusal(Error::WrongAmount as u32)));
    assert_eq!(world.snapshot(&parties), before);

    // A plan is found before anyone signs: a name with no such plan is
    // refused as missing, signed or not.
    for signed in [
        &[][..],
        &[by(&stranger, &strangers_own), by(&shop, &strangers_own)][..],
    ] {
        let outcome = call_signed::<i128>(
            env,
            &world.plan,
            "collect",
            (stranger.clone(), id, payout).into_val(env),
            signed,
        );
        assert_eq!(outcome, Err(refusal(Error::NoSuchPlan as u32)));
    }
    for number in [0, id + 1, u32::MAX] {
        world.assert_refused(&parties, Error::NoSuchPlan, || {
            world.collect(&family, number, payout)
        });
    }
    assert_eq!(world.snapshot(&parties), before);

    let outcome = world
        .plan()
        .mock_auths(&[by(&family, &exact), by(&shop, &exact)])
        .try_collect(&family, &id, &payout);
    let signed = AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            world.plan.clone(),
            symbol_short!("collect"),
            args.clone(),
        )),
        sub_invocations: vec![],
    };
    let auths = env.auths();
    assert_eq!(auths.len(), 2, "{auths:?}");
    assert!(
        auths.contains(&(family.clone(), signed.clone())),
        "{auths:?}"
    );
    assert!(auths.contains(&(shop.clone(), signed)), "{auths:?}");
    assert_eq!(outcome, Ok(Ok(payout)));
    assert_eq!(world.gold_of(&shop), payout);
    assert_eq!(world.gold_of(&family), 0);
    assert_eq!(world.gold_of(&other_shop), 0);
    assert_eq!(world.gold_of(&stranger), 0);
    world.assert_books(
        &[(family, id), (other_family, other_id)],
        &[shop, other_shop],
    );
}

// C10
#[test]
fn a_shop_account_with_no_gold_line_gets_its_payout_in_one_call() {
    let world = World::new();
    let shop = world.new_account();
    let (family, id) = world.family_with_plan(&shop, &terms(HUNDRED_DOLLARS, 3, 60, 0));
    world.pay_months(&family, id, 2);
    assert_eq!(world.now(), START_TIME + 60);
    assert_eq!(world.gold_line(&shop), None);

    // The helper asserts the shop signed `collect` with `trust` inside it,
    // and that the one transfer came from the contract.
    assert_eq!(
        world.assert_collects(&family, id),
        2 * HUNDRED_DOLLARS_OF_GOLD
    );
    assert_eq!(
        world.gold_line(&shop),
        Some(2 * HUNDRED_DOLLARS_OF_GOLD as i64)
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C3
#[test]
fn the_collected_plan_holds_nothing_and_no_write_reaches_it() {
    let world = World::new();
    let env = &world.env;
    let shop = world.shop_with_pool(2 * BONUS);
    world.mint_gold(&shop, ONE_GRAM);
    let [(family, id)] = paid_plans(&world, [(&shop, 3)]);
    world.move_to(END + 1);
    let payout = 3 * HUNDRED_DOLLARS_OF_GOLD + BONUS;
    assert_eq!(world.assert_collects(&family, id), payout);
    let closed = world.plan().get_plan(&family, &id);
    let holders = [&family, &shop, &world.plan];

    // Nobody signing: signatures are asked for before the plan is found
    // closed.
    let outcome = call_signed::<i128>(
        env,
        &world.plan,
        "collect",
        (family.clone(), id, payout).into_val(env),
        &[],
    );
    assert_eq!(outcome, Err(missing_signature()));

    // The seven writes that name a plan.
    world.assert_refused(&holders, Error::PlanClosed, || world.pay(&family, id));
    world.assert_refused(&holders, Error::PlanClosed, || world.leave(&family, id));
    for grams in [payout, 3 * HUNDRED_DOLLARS_OF_GOLD, 0] {
        world.assert_refused(&holders, Error::PlanClosed, || {
            world.collect(&family, id, grams)
        });
    }
    world.assert_refused(&holders, Error::PlanClosed, || world.knock(&family, id));
    world.assert_refused(&holders, Error::PlanClosed, || world.answer(&family, id));
    world.move_to(END + ANSWER_SECS);
    world.assert_refused(&holders, Error::PlanClosed, || {
        world.claim_missed(&family, id)
    });
    world.move_to(CLOSE);
    world.assert_refused(&holders, Error::PlanClosed, || {
        world.release_bonus(&family, id)
    });

    // The five that do not: a faucet claim, a desk sale, a funding, a
    // withdrawal and a new plan for the same family at the same shop.
    let newcomer = world.someone();
    world.claim_dollars(&newcomer);
    world
        .desk()
        .mock_all_auths()
        .buy(&newcomer, &HUNDRED_DOLLARS, &1, &newcomer);
    world.plan().mock_all_auths().fund_pool(&shop, &ONE_GRAM);
    world
        .plan()
        .mock_all_auths()
        .withdraw_pool(&shop, &ONE_GRAM);
    assert_eq!(world.open_plan(&family, &shop, &bonus_terms()), id + 1);
    assert_eq!(world.plan().get_plan(&family, &id), closed);

    assert_eq!(world.gold_of(&family), 0);
    assert_eq!(world.gold_of(&shop), payout + ONE_GRAM);
    world.assert_books(&[(family.clone(), id), (family, id + 1)], &[shop]);
}

// C22
#[test]
fn collecting_touches_only_its_plan_its_shop_and_the_totals_whatever_others_do() {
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

    // Five other families join, some at the same shop, all pay every month,
    // and two collect before this family does.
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
    let mut paying = vec![(&family, 1, 3)];
    paying.extend(others.iter().map(|other| (other, 1, 3)));
    world.pay_on_time(&paying);
    assert_eq!(world.now(), START_TIME + 120);
    let payout = 3 * HUNDRED_DOLLARS_OF_GOLD + BONUS;
    for other in &others[..2] {
        assert_eq!(world.collect(other, 1, payout), Ok(payout));
    }

    let expected: std::collections::BTreeSet<xdr::ScVal> = [
        PlanKey::Plan(family.clone(), 1),
        PlanKey::Shop(shop.clone()),
        PlanKey::Counters,
    ]
    .iter()
    .map(|key| world.key(key))
    .collect();
    let (outcome, touched) = world.records_touched_by(|| world.collect(&family, 1, payout));
    assert_eq!(outcome, Ok(payout));
    assert_eq!(touched, expected);
}

// C13
#[test]
fn collecting_renews_what_it_writes_after_17_281_ledgers_and_not_at_17_280() {
    let world = World::new();
    let shop = world.shop_with_pool(3 * BONUS);
    let plans: std::vec::Vec<(Address, u32)> = (0..3)
        .map(|_| world.family_with_plan(&shop, &bonus_terms()))
        .collect();
    for (family, id) in &plans {
        world.pay_months(family, *id, 1);
    }
    let longest = world.max_life();
    let lives = |family: &Address, id: u32| {
        let records = world.records(&world.plan);
        [
            world.key(&PlanKey::Plan(family.clone(), id)),
            world.key(&PlanKey::Shop(shop.clone())),
            world.key(&PlanKey::Counters),
            xdr::ScVal::LedgerKeyContractInstance,
        ]
        .map(|key| world.life_left(records[&key].1))
    };
    let collect_checked = |(family, id): &(Address, u32)| {
        world.with_life_rule_checked(&world.plan, || {
            world.collect(family, *id, HUNDRED_DOLLARS_OF_GOLD)
        })
    };

    assert_eq!(collect_checked(&plans[0]), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(lives(&plans[0].0, plans[0].1), [longest; 4]);

    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    assert_eq!(collect_checked(&plans[1]), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(
        lives(&plans[1].0, plans[1].1),
        [longest - RENEW_AFTER_LEDGERS; 4]
    );

    world.advance_ledgers(1);
    assert_eq!(collect_checked(&plans[2]), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(lives(&plans[2].0, plans[2].1), [longest; 4]);

    // The collected plans are kept: the record outlives the gold it held.
    for (family, id) in &plans {
        assert!(!world.plan().get_plan(family, id).open);
    }
}
