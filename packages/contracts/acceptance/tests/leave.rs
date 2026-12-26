//! Leaving: a family closes a plan and takes home every gram it paid for,
//! at any second, whoever else has failed, and the bonus goes back to the
//! shop's free pool.
//!
//! Not covered here: the other ways of closing a plan (collect.rs, knock.rs)
//! and leaving during an open knock (knock.rs), a family that is a contract
//! with its own signature rules, an account too short of XLM to open a gold
//! line, a gold line that is full or frozen, token records archived by a
//! long absence, and what leaving costs on the network.

use acceptance::{
    call_signed, missing_signature, refusal, terms, Misbehaviour, PlanKey, World, LIVE_ROUND,
    ONE_DOLLAR, RENEW_AFTER_LEDGERS, REPORTED_GRAMS, START_TIME,
};
use plan::{Error, Left, Plan, Terms};
use soroban_sdk::{
    events::Event,
    symbol_short,
    testutils::{AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke},
    xdr, Address, IntoVal, Val, Vec,
};

const HUNDRED_DOLLARS: i128 = 100 * ONE_DOLLAR;

/// What 100 dollars buys at the live price, worked out by hand in desk.rs.
const HUNDRED_DOLLARS_OF_GOLD: i128 = 8_710_840;

const ONE_GRAM: i128 = 10_000_000;
const BONUS: i128 = 2 * ONE_GRAM;

/// The first second after the last of 3 one-minute months.
const END: u64 = START_TIME + 3 * 60;

/// Twenty days past the end, still inside the life of every record the
/// call reads.
const LONG_AFTER_END: u64 = END + 20 * 24 * 60 * 60;

/// 100 dollars a month for 3 one-minute months, with a bonus of 2 grams.
fn bonus_terms() -> Terms {
    terms(HUNDRED_DOLLARS, 3, 60, BONUS)
}

/// A new family holding the faucet's 1,000 dollars, with a plan at `shop`.
fn family_with_plan(world: &World, shop: &Address, terms: &Terms) -> (Address, u32) {
    let family = world.someone();
    world.claim_dollars(&family);
    let id = world.open_plan(&family, shop, terms);
    (family, id)
}

fn pay(world: &World, family: &Address, id: u32) -> i128 {
    let month = world.next_month(family, id);
    world.plan().mock_all_auths().pay(family, &id, &month, &1)
}

/// Leaves with every signature allowed, for tests that are not about who
/// signs or what leaving does.
fn leave(world: &World, family: &Address, id: u32) -> Result<i128, Error> {
    match world.plan().mock_all_auths().try_leave(family, &id) {
        Ok(Ok(grams)) => Ok(grams),
        Err(Ok(error)) => Err(error),
        other => panic!("leave crashed: {other:?}"),
    }
}

fn is_account(who: &Address) -> bool {
    matches!(who.into(), xdr::ScAddress::Account(_))
}

/// The family's gold in its own hands. An account without a gold line has
/// none.
fn gold_at_home(world: &World, family: &Address) -> i128 {
    if is_account(family) {
        world.gold_line(family).map_or(0, i128::from)
    } else {
        world.gold_of(family)
    }
}

/// Leaves the family's plan `id` and checks everything that must follow:
/// the family gets exactly the plan's grams and nothing more; the bonus
/// goes back to the shop's free pool, not to the shop's hands; the shop's
/// figures and the totals fall by exactly this plan's share; the plan stays
/// as a closed, empty record; `Left` is published; the family signs only
/// `leave`, with the gold token's `trust` inside it when that opens a gold
/// line; and the only calls made are to the gold token, ending with one
/// transfer of the grams when there are any. Returns the grams sent.
fn assert_leaves_in_full(world: &World, family: &Address, id: u32) -> i128 {
    let env = &world.env;
    let before = world.plan().get_plan(family, &id);
    assert!(before.open, "the plan must be open to test leaving");
    let shop = before.shop.clone();
    let shop_before = world.plan().get_shop(&shop);
    let totals_before = world.plan().totals();
    let at_home = gold_at_home(world, family);
    let shop_hands = world.gold_of(&shop);
    let opens_line = is_account(family) && world.gold_line(family).is_none() && before.grams > 0;

    let sent = world.plan().mock_all_auths().leave(family, &id);
    let calls = world.calls();
    let auths = env.auths();
    let events = env.events().all().filter_by_contract(&world.plan);

    assert_eq!(sent, before.grams);
    let left = Left {
        family: family.clone(),
        plan: id,
        shop: shop.clone(),
        grams: before.grams,
        bonus_returned: before.bonus,
    };
    assert_eq!(events, [left.to_xdr(env, &world.plan)]);

    let trust = AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            world.gold.clone(),
            symbol_short!("trust"),
            (family.clone(),).into_val(env),
        )),
        sub_invocations: vec![],
    };
    let signed = AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            world.plan.clone(),
            symbol_short!("leave"),
            (family.clone(), id).into_val(env),
        )),
        sub_invocations: if opens_line { vec![trust] } else { vec![] },
    };
    assert_eq!(auths, [(family.clone(), signed)]);

    assert_eq!(
        calls.first(),
        Some(&world.call(&world.plan, "leave", (family.clone(), id)))
    );
    assert!(
        calls[1..].iter().all(|call| call.contract == world.gold),
        "leave called something other than the gold token: {calls:?}"
    );
    let moves: std::vec::Vec<_> = calls
        .iter()
        .filter(|call| call.function == "trust" || call.function == "transfer")
        .cloned()
        .collect();
    if before.grams > 0 {
        assert_eq!(
            moves,
            [
                world.call(&world.gold, "trust", (family.clone(),)),
                world.call(
                    &world.gold,
                    "transfer",
                    (world.plan.clone(), family.clone(), before.grams)
                ),
            ]
        );
    } else {
        assert_eq!(moves, [], "nothing may be sent or opened for no grams");
    }

    assert_eq!(
        world.plan().get_plan(family, &id),
        Plan {
            grams: 0,
            bonus: 0,
            open: false,
            knocked_at: None,
            ..before.clone()
        }
    );
    assert_eq!(gold_at_home(world, family), at_home + before.grams);
    assert_eq!(world.gold_of(&shop), shop_hands);

    let shop_after = world.plan().get_shop(&shop);
    assert_eq!(shop_after.free, shop_before.free + before.bonus);
    assert_eq!(shop_after.reserved, shop_before.reserved - before.bonus);
    assert_eq!(shop_after.owed, shop_before.owed - before.grams);
    assert_eq!(shop_after.open_plans, shop_before.open_plans - 1);

    let totals = world.plan().totals();
    assert_eq!(totals.owed, totals_before.owed - before.grams);
    assert_eq!(totals.pooled, totals_before.pooled);
    assert_eq!(totals.held, totals_before.held - before.grams);
    sent
}

// C2, C3, C11
#[test]
fn the_family_gets_back_exactly_what_it_paid_for_and_the_bonus_goes_back_to_the_pool() {
    let world = World::new();
    let shop = world.shop_with_pool(4 * BONUS);
    let families: std::vec::Vec<(Address, u32)> = (0..4)
        .map(|_| family_with_plan(&world, &shop, &bonus_terms()))
        .collect();
    let books = || world.assert_books(&families, std::slice::from_ref(&shop));

    // Family k makes k payments: none, one, two, or all three.
    for month in 0..3 {
        world.move_to(START_TIME + 60 * month as u64);
        for (family, id) in &families[month + 1..] {
            assert_eq!(pay(&world, family, *id), HUNDRED_DOLLARS_OF_GOLD);
        }
    }
    books();

    for (payments, (family, id)) in families.iter().enumerate() {
        let saved = payments as i128 * HUNDRED_DOLLARS_OF_GOLD;
        assert_eq!(world.plan().get_plan(family, id).grams, saved);
        assert_eq!(assert_leaves_in_full(&world, family, *id), saved);
        assert_eq!(world.gold_of(family), saved, "{payments} payments");
        books();
    }

    assert_eq!(
        world.plan().get_shop(&shop),
        plan::Shop {
            free: 4 * BONUS,
            reserved: 0,
            owed: 0,
            open_plans: 0,
        }
    );
    assert_eq!(world.gold_of(&world.plan), 4 * BONUS);
    assert_eq!(world.gold_of(&shop), 0);
}

// C6, C11
#[test]
fn a_family_can_leave_at_any_second_of_the_plan_and_long_after_it() {
    let world = World::new();
    let shop = world.shop_with_pool(6 * BONUS);
    let families: std::vec::Vec<(Address, u32)> = (0..6)
        .map(|_| family_with_plan(&world, &shop, &bonus_terms()))
        .collect();
    let books = || world.assert_books(&families, std::slice::from_ref(&shop));
    for (family, id) in &families {
        pay(&world, family, *id);
    }
    let (all_paid, all_paid_id) = &families[5];
    let leaves_with_one_payment = |n: usize| {
        let (family, id) = &families[n];
        assert_eq!(
            assert_leaves_in_full(&world, family, *id),
            HUNDRED_DOLLARS_OF_GOLD,
            "at {}",
            world.now()
        );
        books();
    };

    // The plan's first second, mid-plan with a month missed, the last
    // second, the end, and long after the end with months missed.
    leaves_with_one_payment(0);
    world.move_to(START_TIME + 60);
    pay(&world, all_paid, *all_paid_id);
    world.set_clock(START_TIME + 90);
    leaves_with_one_payment(1);
    world.move_to(START_TIME + 120);
    pay(&world, all_paid, *all_paid_id);
    world.set_clock(END - 1);
    leaves_with_one_payment(2);
    world.set_clock(END);
    leaves_with_one_payment(3);
    world.set_clock(LONG_AFTER_END);
    leaves_with_one_payment(4);

    // Every month paid, long after the end.
    assert_eq!(
        assert_leaves_in_full(&world, all_paid, *all_paid_id),
        3 * HUNDRED_DOLLARS_OF_GOLD
    );
    books();
}

// C3
#[test]
fn the_closed_plan_holds_nothing_and_refuses_every_later_write() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let (family, id) = family_with_plan(&world, &shop, &bonus_terms());
    pay(&world, &family, id);
    world.move_to(START_TIME + 60);
    let open = world.plan().get_plan(&family, &id);

    assert_eq!(
        assert_leaves_in_full(&world, &family, id),
        HUNDRED_DOLLARS_OF_GOLD
    );
    let closed = world.plan().get_plan(&family, &id);
    assert_eq!(
        closed,
        Plan {
            shop: shop.clone(),
            terms: bonus_terms(),
            start: START_TIME,
            paid: 1,
            grams: 0,
            bonus: 0,
            knocked_at: None,
            answered_at: open.answered_at,
            open: false,
        }
    );

    // The second payment is due, so only the closing can refuse it.
    let before = world.snapshot(&[&family, &shop, &world.plan]);
    let pays =
        world
            .plan()
            .mock_all_auths()
            .try_pay(&family, &id, &world.next_month(&family, id), &1);
    assert_eq!(pays, Err(Ok(Error::PlanClosed)));
    assert_eq!(world.snapshot(&[&family, &shop, &world.plan]), before);
    assert_eq!(leave(&world, &family, id), Err(Error::PlanClosed));
    assert_eq!(world.snapshot(&[&family, &shop, &world.plan]), before);
    assert_eq!(world.usd_of(&family), 900 * ONE_DOLLAR);
    assert_eq!(world.gold_of(&family), HUNDRED_DOLLARS_OF_GOLD);
    world.assert_books(&[(family, id)], &[shop]);
}

// C1, C10
#[test]
fn only_the_familys_own_signature_can_leave() {
    let world = World::new();
    let env = &world.env;
    let shop = world.shop_with_pool(BONUS);
    let (family, id) = family_with_plan(&world, &shop, &bonus_terms());
    pay(&world, &family, id);
    let stranger = world.someone();
    let args: Vec<Val> = (family.clone(), id).into_val(env);
    let leave_plan = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "leave",
        args: args.clone(),
        sub_invokes: &[],
    };
    let signed_by = |address| MockAuth {
        address,
        invoke: &leave_plan,
    };
    let parties = [&family, &shop, &stranger, &world.plan];
    let before = world.snapshot(&parties);

    // The plan's own shop is a stranger to the family's way out.
    for (case, signed) in [
        &[][..],
        &[signed_by(&shop)][..],
        &[signed_by(&stranger)][..],
    ]
    .into_iter()
    .enumerate()
    {
        let outcome = call_signed::<i128>(env, &world.plan, "leave", args.clone(), signed);
        assert_eq!(outcome, Err(missing_signature()), "case {case}");
        assert_eq!(world.snapshot(&parties), before);
    }

    // Fully signed by a stranger, for the stranger's own name.
    let own_name = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "leave",
        args: (stranger.clone(), id).into_val(env),
        sub_invokes: &[],
    };
    let outcome = call_signed::<i128>(
        env,
        &world.plan,
        "leave",
        (stranger.clone(), id).into_val(env),
        &[MockAuth {
            address: &stranger,
            invoke: &own_name,
        }],
    );
    assert_eq!(outcome, Err(refusal(Error::NoSuchPlan as u32)));
    assert_eq!(world.snapshot(&parties), before);

    let outcome = world
        .plan()
        .mock_auths(&[signed_by(&family)])
        .try_leave(&family, &id);
    assert_eq!(
        env.auths(),
        [(
            family.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    world.plan.clone(),
                    symbol_short!("leave"),
                    args.clone(),
                )),
                sub_invocations: vec![],
            },
        )]
    );
    assert_eq!(outcome, Ok(Ok(HUNDRED_DOLLARS_OF_GOLD)));
    assert_eq!(world.gold_of(&family), HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(world.gold_of(&stranger), 0);
    assert_eq!(world.gold_of(&shop), 0);
    world.assert_books(&[(family, id)], &[shop]);
}

// C1
#[test]
fn an_unknown_plan_is_refused() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let (family, id) = family_with_plan(&world, &shop, &bonus_terms());
    pay(&world, &family, id);
    let never_seen = world.someone();
    let before = world.snapshot(&[&family, &never_seen, &world.plan]);

    for (who, number) in [
        (&family, 0),
        (&family, id + 1),
        (&family, u32::MAX),
        (&never_seen, 1),
    ] {
        assert_eq!(
            leave(&world, who, number),
            Err(Error::NoSuchPlan),
            "plan {number}"
        );
        assert_eq!(world.snapshot(&[&family, &never_seen, &world.plan]), before);
    }
    world.assert_books(&[(family, id)], &[shop]);
}

/// A family that has paid twice at a shop whose pool backs its bonus, ready
/// for the rest of the world to fail before it leaves.
fn paid_twice(world: &World, terms: &Terms) -> (Address, u32, Address) {
    let shop = world.shop_with_pool(BONUS);
    let (family, id) = family_with_plan(world, &shop, terms);
    pay(world, &family, id);
    world.move_to(START_TIME + terms.period_secs);
    pay(world, &family, id);
    (family, id, shop)
}

// C11
#[test]
fn leaving_works_when_the_shop_has_emptied_its_free_pool() {
    let world = World::new();
    let shop = world.shop_with_pool(5 * ONE_GRAM);
    let (family, id) = family_with_plan(&world, &shop, &bonus_terms());
    pay(&world, &family, id);
    assert_eq!(
        world
            .plan()
            .mock_all_auths()
            .withdraw_pool(&shop, &(5 * ONE_GRAM - BONUS)),
        0
    );

    assert_eq!(
        assert_leaves_in_full(&world, &family, id),
        HUNDRED_DOLLARS_OF_GOLD
    );
    assert_eq!(world.plan().get_shop(&shop).free, BONUS);
    assert_eq!(
        world.plan().mock_all_auths().withdraw_pool(&shop, &BONUS),
        0
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C11
#[test]
fn leaving_works_when_the_desk_always_fails() {
    let world = World::with_fake_desk(Misbehaviour::Honest);
    let (family, id, shop) = paid_twice(&world, &bonus_terms());
    world.fake_desk().shut_down();
    world.move_to(START_TIME + 120);
    let payment =
        world
            .plan()
            .mock_all_auths()
            .try_pay(&family, &id, &world.next_month(&family, id), &1);
    assert!(payment.is_err(), "the desk must be down: {payment:?}");

    assert_eq!(
        assert_leaves_in_full(&world, &family, id),
        2 * REPORTED_GRAMS
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C11
#[test]
fn leaving_works_when_the_oracle_has_no_price() {
    let world = World::new();
    let (family, id, shop) = paid_twice(&world, &bonus_terms());
    world.oracle().clear_price();
    assert_eq!(
        world.desk().try_quote(&HUNDRED_DOLLARS),
        Err(Ok(gold_desk::Error::NoPrice))
    );

    assert_eq!(
        assert_leaves_in_full(&world, &family, id),
        2 * HUNDRED_DOLLARS_OF_GOLD
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C11
#[test]
fn leaving_works_when_the_price_is_stale() {
    let world = World::new();
    // Ten-minute months keep the plan running while the price ages. The
    // second payment left the price stamped with the round 600 seconds in;
    // 901 seconds later it is stale, with the third month due.
    let (family, id, shop) = paid_twice(&world, &terms(HUNDRED_DOLLARS, 3, 600, BONUS));
    world.set_clock(LIVE_ROUND + 600 + 901);
    assert_eq!(
        world.desk().try_quote(&HUNDRED_DOLLARS),
        Err(Ok(gold_desk::Error::StalePrice))
    );
    let payment =
        world
            .plan()
            .mock_all_auths()
            .try_pay(&family, &id, &world.next_month(&family, id), &1);
    assert!(payment.is_err(), "the price must be too old: {payment:?}");

    assert_eq!(
        assert_leaves_in_full(&world, &family, id),
        2 * HUNDRED_DOLLARS_OF_GOLD
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C11
#[test]
fn leaving_works_when_the_oracle_fails_outright() {
    let world = World::new();
    let (family, id, shop) = paid_twice(&world, &bonus_terms());
    world.oracle().break_down();
    let quote = world.desk().try_quote(&HUNDRED_DOLLARS);
    assert!(quote.is_err(), "the oracle must be down: {quote:?}");

    assert_eq!(
        assert_leaves_in_full(&world, &family, id),
        2 * HUNDRED_DOLLARS_OF_GOLD
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C1, C2, C22
#[test]
fn leaving_one_plan_leaves_every_other_plan_untouched() {
    let world = World::new();
    let shop = world.shop_with_pool(2 * BONUS);
    let other_shop = world.shop_with_pool(BONUS);
    let first = family_with_plan(&world, &shop, &bonus_terms());
    let neighbour = family_with_plan(&world, &shop, &bonus_terms());
    let elsewhere = family_with_plan(&world, &other_shop, &bonus_terms());
    let plans = [first.clone(), neighbour.clone(), elsewhere.clone()];
    for (family, id) in &plans {
        pay(&world, family, *id);
    }
    let books = || world.assert_books(&plans, &[shop.clone(), other_shop.clone()]);
    books();

    let others = |world: &World| {
        (
            world.plan().get_plan(&neighbour.0, &neighbour.1),
            world.plan().get_plan(&elsewhere.0, &elsewhere.1),
            world.plan().get_shop(&other_shop),
            world.gold_of(&neighbour.0),
            world.gold_of(&elsewhere.0),
        )
    };
    let before = others(&world);
    assert_eq!(
        assert_leaves_in_full(&world, &first.0, first.1),
        HUNDRED_DOLLARS_OF_GOLD
    );
    assert_eq!(others(&world), before);
    books();

    // Each later leave still pays in full.
    for (family, id) in [&neighbour, &elsewhere] {
        assert_eq!(
            assert_leaves_in_full(&world, family, *id),
            HUNDRED_DOLLARS_OF_GOLD
        );
        books();
    }
    assert_eq!(world.plan().totals().owed, 0);
    assert_eq!(world.gold_of(&world.plan), 3 * BONUS);
}

// C10, C11
#[test]
fn a_new_account_with_no_gold_line_gets_its_gold_in_one_call() {
    let world = World::new();
    let shop = world.shop_with_pool(BONUS);
    let account = world.new_account();
    // A G address cannot carry a mock contract, so every signature is
    // allowed here and the signatures actually asked for are asserted.
    world.faucet().mock_all_auths().claim(&account);
    let id = world.open_plan(&account, &shop, &bonus_terms());
    pay(&world, &account, id);
    assert_eq!(world.gold_line(&account), None);

    // The helper asserts the family signed `leave` with `trust` inside it,
    // and that the one transfer came from the contract.
    assert_eq!(
        assert_leaves_in_full(&world, &account, id),
        HUNDRED_DOLLARS_OF_GOLD
    );
    assert_eq!(
        world.gold_line(&account),
        Some(HUNDRED_DOLLARS_OF_GOLD as i64)
    );
    world.assert_books(&[(account, id)], &[shop]);
}

// C9
#[test]
fn leaving_with_no_grams_sends_nothing_and_opens_no_gold_line() {
    let world = World::new();
    let shop = world.shop_with_pool(2 * BONUS);
    let account = world.new_account();
    let account_id = world.open_plan(&account, &shop, &bonus_terms());
    let family = world.someone();
    let family_id = world.open_plan(&family, &shop, &bonus_terms());

    assert_eq!(assert_leaves_in_full(&world, &account, account_id), 0);
    assert_eq!(world.gold_line(&account), None);
    assert_eq!(assert_leaves_in_full(&world, &family, family_id), 0);
    assert_eq!(world.gold_of(&family), 0);
    assert_eq!(world.plan().get_shop(&shop).free, 2 * BONUS);
    world.assert_books(&[(account, account_id), (family, family_id)], &[shop]);
}

// C1, C3
#[test]
fn closing_one_plan_keeps_the_familys_other_plan_open_and_unchanged() {
    let world = World::new();
    let shop = world.shop_with_pool(2 * BONUS);
    let (family, first) = family_with_plan(&world, &shop, &bonus_terms());
    let second = world.open_plan(&family, &shop, &bonus_terms());
    pay(&world, &family, first);
    pay(&world, &family, second);
    let kept = world.plan().get_plan(&family, &second);

    assert_eq!(
        assert_leaves_in_full(&world, &family, first),
        HUNDRED_DOLLARS_OF_GOLD
    );
    assert_eq!(world.plan().get_plan(&family, &second), kept);
    assert!(kept.open);

    world.move_to(START_TIME + 60);
    assert_eq!(pay(&world, &family, second), HUNDRED_DOLLARS_OF_GOLD);
    assert_eq!(
        assert_leaves_in_full(&world, &family, second),
        2 * HUNDRED_DOLLARS_OF_GOLD
    );
    assert_eq!(world.gold_of(&family), 3 * HUNDRED_DOLLARS_OF_GOLD);
    world.assert_books(&[(family.clone(), first), (family, second)], &[shop]);
}

// C22
#[test]
fn leaving_touches_only_its_plan_its_shop_and_the_totals_whatever_others_do() {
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
    pay(&world, &family, 1);

    // Five other families join, some at the same shop, all pay, and two
    // leave before this family does.
    for n in 0..5 {
        let other = world.party(10 + n);
        let other_shop = if n % 2 == 0 {
            shop.clone()
        } else {
            world.shop_with_pool(BONUS)
        };
        world.claim_dollars(&other);
        assert_eq!(world.open_plan(&other, &other_shop, &bonus_terms()), 1);
        pay(&world, &other, 1);
        if n < 2 {
            assert_eq!(leave(&world, &other, 1), Ok(HUNDRED_DOLLARS_OF_GOLD));
        }
    }

    let expected: std::collections::BTreeSet<_> = [
        PlanKey::Plan(family.clone(), 1),
        PlanKey::Shop(shop.clone()),
        PlanKey::Counters,
    ]
    .iter()
    .map(|key| world.key(key))
    .collect();
    let (outcome, touched) = world.records_touched_by(|| leave(&world, &family, 1));
    assert_eq!(outcome, Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(touched, expected);
}

// C13
#[test]
fn leaving_renews_what_it_writes_after_17_281_ledgers_and_not_at_17_280() {
    let world = World::new();
    let shop = world.shop_with_pool(3 * BONUS);
    let plans: std::vec::Vec<(Address, u32)> = (0..3)
        .map(|_| family_with_plan(&world, &shop, &bonus_terms()))
        .collect();
    for (family, id) in &plans {
        pay(&world, family, *id);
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
    let leave_checked = |(family, id): &(Address, u32)| {
        world.with_life_rule_checked(&world.plan, || leave(&world, family, *id))
    };

    assert_eq!(leave_checked(&plans[0]), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(lives(&plans[0].0, plans[0].1), [longest; 4]);

    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    assert_eq!(leave_checked(&plans[1]), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(
        lives(&plans[1].0, plans[1].1),
        [longest - RENEW_AFTER_LEDGERS; 4]
    );

    world.advance_ledgers(1);
    assert_eq!(leave_checked(&plans[2]), Ok(HUNDRED_DOLLARS_OF_GOLD));
    assert_eq!(lives(&plans[2].0, plans[2].1), [longest; 4]);

    // The closed plans are kept: the record outlives the gold it held.
    for (family, id) in &plans {
        assert!(!world.plan().get_plan(family, id).open);
    }
}
