//! Record lives: every record a call writes is lifted to the longest life
//! the network allows, but only once more than 17,280 ledgers (about a day)
//! have passed since it was last there. A contract's instance goes to the
//! longest life only in its constructor; after that each writing call adds
//! exactly 17,281 ledgers to it once more than 17,280 are missing, however
//! many more, and nothing otherwise. A renewal on every call makes the fee
//! drift between simulation and execution; no renewal at all lets a
//! family's gold be archived; an instance lifted all the way by whoever
//! calls first after a long quiet spell hands that caller the rent of every
//! quiet day.
//!
//! Not covered here: the contracts' code entries, which the network tops up
//! with the instance (contracts registered natively in tests have none; the
//! testnet deploy checks them), the token contracts' own records, restoring
//! an archived record, and calls that only read.

use acceptance::{
    terms, FaucetKey, PlanKey, Records, World, MAX_ENTRY_TTL, ONE_DOLLAR, RENEW_AFTER_LEDGERS,
    TOP_UP_LEDGERS,
};
use soroban_sdk::{xdr, Address};

const INSTANCE: xdr::ScVal = xdr::ScVal::LedgerKeyContractInstance;

/// Half a day, so payments fall due on both sides of the one-day boundary.
const HALF_DAY_SECS: u64 = 43_200;

/// Runs `call` and checks the rule on every record `contract` holds, the
/// instance included. See `World::with_life_rule_checked`.
fn with_rule_checked<R>(world: &World, contract: &Address, call: impl FnOnce() -> R) -> R {
    world.with_life_rule_checked(contract, call)
}

fn life(world: &World, records: &Records, key: &xdr::ScVal) -> u32 {
    let (_, until) = records.get(key).expect("the record exists");
    world.life_left(*until)
}

fn plan_life(world: &World, key: &PlanKey) -> u32 {
    life(world, &world.records(&world.plan), &world.key(key))
}

// C13
#[test]
fn the_three_constructors_leave_their_instance_at_the_longest_life() {
    let world = World::new();
    assert_eq!(world.max_life(), MAX_ENTRY_TTL - 1);
    for contract in [&world.faucet, &world.desk, &world.plan] {
        let records = world.records(contract);
        assert_eq!(life(&world, &records, &INSTANCE), world.max_life());
    }
}

// C13
#[test]
fn a_join_and_a_payment_leave_what_they_write_at_the_longest_life() {
    let world = World::new();
    let family = world.someone();
    let shop = world.someone();
    world.claim_dollars(&family);
    let longest = world.max_life();

    let id = with_rule_checked(&world, &world.plan, || {
        world.open_plan(&family, &shop, &terms(100 * ONE_DOLLAR, 3, 60, 0))
    });
    for key in [
        PlanKey::Plan(family.clone(), id),
        PlanKey::PlanCount(family.clone()),
        PlanKey::Shop(shop.clone()),
    ] {
        assert_eq!(plan_life(&world, &key), longest, "{key:?}");
    }

    with_rule_checked(&world, &world.plan, || {
        world.plan().mock_all_auths().pay(&family, &id, &1, &1)
    });
    for key in [
        PlanKey::Plan(family.clone(), id),
        PlanKey::Shop(shop.clone()),
        PlanKey::Counters,
    ] {
        assert_eq!(plan_life(&world, &key), longest, "{key:?}");
    }
    let records = world.records(&world.plan);
    assert_eq!(life(&world, &records, &INSTANCE), longest);
}

// C13
#[test]
fn plan_records_are_renewed_after_17_281_ledgers_and_not_at_17_280() {
    let world = World::new();
    let family = world.someone();
    let shop = world.someone();
    world.claim_dollars(&family);
    let longest = world.max_life();
    let plan_terms = terms(100 * ONE_DOLLAR, 11, HALF_DAY_SECS, 0);
    let pay = |id: u32| {
        with_rule_checked(&world, &world.plan, || {
            let month = world.next_month(&family, id);
            world.plan().mock_all_auths().pay(&family, &id, &month, &1)
        })
    };
    let join = || {
        with_rule_checked(&world, &world.plan, || {
            world.open_plan(&family, &shop, &plan_terms)
        })
    };
    let instance_life = || life(&world, &world.records(&world.plan), &INSTANCE);

    assert_eq!(join(), 1);
    pay(1);

    // A day of ledgers later: written again, but not yet due.
    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    let kept = longest - RENEW_AFTER_LEDGERS;
    pay(1);
    for key in [
        PlanKey::Plan(family.clone(), 1),
        PlanKey::Shop(shop.clone()),
        PlanKey::Counters,
    ] {
        assert_eq!(plan_life(&world, &key), kept, "{key:?}");
    }
    assert_eq!(instance_life(), kept);
    assert_eq!(join(), 2);
    assert_eq!(plan_life(&world, &PlanKey::PlanCount(family.clone())), kept);
    assert_eq!(
        plan_life(&world, &PlanKey::Plan(family.clone(), 2)),
        longest
    );

    // One ledger more and the next write lifts each record it touches. A
    // join goes first here, so it must renew the shop on its own, and add
    // the one top-up that brings the instance, 17,281 short, back to the
    // longest life.
    world.advance_ledgers(1);
    assert_eq!(join(), 3);
    for key in [
        PlanKey::PlanCount(family.clone()),
        PlanKey::Shop(shop.clone()),
    ] {
        assert_eq!(plan_life(&world, &key), longest, "{key:?}");
    }
    assert_eq!(instance_life(), longest);
    pay(1);
    for key in [PlanKey::Plan(family.clone(), 1), PlanKey::Counters] {
        assert_eq!(plan_life(&world, &key), longest, "{key:?}");
    }
    // Nothing wrote plan 2, so nothing renewed it.
    assert_eq!(
        plan_life(&world, &PlanKey::Plan(family.clone(), 2)),
        longest - 1
    );

    // Due again a day and a ledger later. A payment goes first this time, so
    // it must renew the shop and top up the instance on its own.
    world.advance_ledgers(RENEW_AFTER_LEDGERS + 1);
    pay(1);
    for key in [
        PlanKey::Plan(family.clone(), 1),
        PlanKey::Shop(shop.clone()),
        PlanKey::Counters,
    ] {
        assert_eq!(plan_life(&world, &key), longest, "{key:?}");
    }
    assert_eq!(instance_life(), longest);
}

// C13
#[test]
fn the_faucet_renews_its_instance_after_17_281_ledgers_and_not_at_17_280() {
    let world = World::new();
    let longest = world.max_life();
    let claim = |who: &Address| {
        with_rule_checked(&world, &world.faucet, || world.claim_dollars(who));
        let records = world.records(&world.faucet);
        let claimed = world.key(&FaucetKey::Claimed(who.clone()));
        (
            life(&world, &records, &claimed),
            life(&world, &records, &INSTANCE),
        )
    };

    assert_eq!(claim(&world.someone()), (longest, longest));
    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    assert_eq!(
        claim(&world.someone()),
        (longest, longest - RENEW_AFTER_LEDGERS)
    );
    world.advance_ledgers(1);
    assert_eq!(claim(&world.someone()), (longest, longest));
}

// C13
#[test]
fn the_desk_renews_its_instance_after_17_281_ledgers_and_not_at_17_280() {
    let world = World::new();
    let longest = world.max_life();
    let payer = world.someone();
    let to = world.someone();
    world.claim_dollars(&payer);
    let buy = || {
        with_rule_checked(&world, &world.desk, || {
            world
                .desk()
                .mock_all_auths()
                .buy(&payer, &(10 * ONE_DOLLAR), &1, &to)
        });
        life(&world, &world.records(&world.desk), &INSTANCE)
    };

    assert_eq!(buy(), longest);
    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    assert_eq!(buy(), longest - RENEW_AFTER_LEDGERS);
    world.advance_ledgers(1);
    assert_eq!(buy(), longest);
}

// C13
#[test]
fn every_contract_tops_up_its_instance_by_17_281_ledgers() {
    assert_eq!(TOP_UP_LEDGERS, RENEW_AFTER_LEDGERS + 1);
    assert_eq!(plan::TOP_UP_LEDGERS, TOP_UP_LEDGERS);
    assert_eq!(gold_desk::TOP_UP_LEDGERS, TOP_UP_LEDGERS);
    assert_eq!(faucet::TOP_UP_LEDGERS, TOP_UP_LEDGERS);
}

/// The quiet spells measured, in days.
const QUIET_DAYS: [u32; 4] = [1, 30, 100, 170];

/// Lets `contract` sit untouched for `days` days of ledgers and one ledger
/// more, so its instance, at the longest life when the spell starts, is due
/// a top-up. Then makes two writing calls in the same ledger, each with the
/// life rule checked, and returns what each added to the instance.
fn top_ups_after_quiet_days(
    world: &World,
    contract: &Address,
    days: u32,
    call: &dyn Fn(),
) -> [u32; 2] {
    let longest = world.max_life();
    let until = || world.records(contract)[&INSTANCE].1;
    assert_eq!(
        world.life_left(until()),
        longest,
        "the spell starts at the top"
    );
    world.advance_ledgers(days * RENEW_AFTER_LEDGERS + 1);
    assert_eq!(
        longest - world.life_left(until()),
        days * RENEW_AFTER_LEDGERS + 1
    );
    [(); 2].map(|()| {
        let before = until();
        with_rule_checked(world, contract, call);
        assert!(world.life_left(until()) <= longest, "past the longest life");
        until() - before
    })
}

/// One top-up per call while more than a day is missing. After a single
/// day and a ledger the first top-up lands exactly on the longest life, so
/// the second call finds nothing to add.
fn expected_top_ups(days: u32) -> [u32; 2] {
    if days == 1 {
        [TOP_UP_LEDGERS, 0]
    } else {
        [TOP_UP_LEDGERS; 2]
    }
}

// C13
#[test]
fn after_a_quiet_spell_each_plan_call_adds_one_day_to_the_instance() {
    for days in QUIET_DAYS {
        let world = World::new();
        let shop = world.someone();
        let fund = || {
            world.mint_gold(&shop, 1);
            world.plan().mock_all_auths().fund_pool(&shop, &1);
        };
        assert_eq!(
            top_ups_after_quiet_days(&world, &world.plan, days, &fund),
            expected_top_ups(days),
            "after {days} days"
        );
        // The records the calls wrote still go to the longest life.
        for key in [PlanKey::Counters, PlanKey::Shop(shop.clone())] {
            assert_eq!(plan_life(&world, &key), world.max_life(), "{key:?}");
        }
    }
}

// C13
#[test]
fn after_a_quiet_spell_each_desk_sale_adds_one_day_to_the_instance() {
    for days in QUIET_DAYS {
        let world = World::new();
        let payer = world.someone();
        let to = world.someone();
        world.claim_dollars(&payer);
        let buy = || {
            world
                .desk()
                .mock_all_auths()
                .buy(&payer, &(10 * ONE_DOLLAR), &1, &to);
        };
        assert_eq!(
            top_ups_after_quiet_days(&world, &world.desk, days, &buy),
            expected_top_ups(days),
            "after {days} days"
        );
    }
}

// C13
#[test]
fn after_a_quiet_spell_each_faucet_claim_adds_one_day_to_the_instance() {
    for days in QUIET_DAYS {
        let world = World::new();
        let longest = world.max_life();
        let claim = || {
            let newcomer = world.someone();
            world.claim_dollars(&newcomer);
            let records = world.records(&world.faucet);
            let claimed = world.key(&FaucetKey::Claimed(newcomer));
            assert_eq!(life(&world, &records, &claimed), longest);
        };
        assert_eq!(
            top_ups_after_quiet_days(&world, &world.faucet, days, &claim),
            expected_top_ups(days),
            "after {days} days"
        );
    }
}

// C13
#[test]
fn a_plan_contract_quiet_for_30_days_is_back_within_a_day_of_the_longest_life_after_29_calls() {
    let world = World::new();
    let shop = world.someone();
    let longest = world.max_life();
    world.advance_ledgers(30 * RENEW_AFTER_LEDGERS + 1);
    let mut added = vec![];
    for _ in 0..30 {
        let before = life(&world, &world.records(&world.plan), &INSTANCE);
        with_rule_checked(&world, &world.plan, || {
            world.mint_gold(&shop, 1);
            world.plan().mock_all_auths().fund_pool(&shop, &1)
        });
        added.push(life(&world, &world.records(&world.plan), &INSTANCE) - before);
    }
    let mut expected = vec![TOP_UP_LEDGERS; 29];
    expected.push(0);
    assert_eq!(added, expected);
    assert_eq!(
        longest - life(&world, &world.records(&world.plan), &INSTANCE),
        30 * RENEW_AFTER_LEDGERS + 1 - 29 * TOP_UP_LEDGERS
    );
}
