//! Record lives: every record a call writes, and the contract's instance,
//! is lifted to the longest life the network allows, but only once more
//! than 17,280 ledgers (about a day) have passed since it was last there. A
//! renewal on every call makes the fee drift between simulation and
//! execution; no renewal at all lets a family's gold be archived.
//!
//! Not covered here: the contracts' code entries (contracts registered
//! natively in tests have none; the testnet deploy checks them), the token
//! contracts' own records, restoring an archived record, and calls that
//! only read.

use acceptance::{
    terms, FaucetKey, PlanKey, Records, World, MAX_ENTRY_TTL, ONE_DOLLAR, RENEW_AFTER_LEDGERS,
};
use soroban_sdk::{xdr, Address};

const INSTANCE: xdr::ScVal = xdr::ScVal::LedgerKeyContractInstance;

/// Half a day, so payments fall due on both sides of the one-day boundary.
const HALF_DAY_SECS: u64 = 43_200;

/// Runs `call` and checks the rule on every record `contract` holds: a new
/// record starts at the longest life; a record written while due (more than
/// 17,280 ledgers short of the longest life) ends at the longest life; a
/// record written while not due keeps the life it had. The instance counts
/// as written by every call.
fn with_rule_checked<R>(world: &World, contract: &Address, call: impl FnOnce() -> R) -> R {
    let before = world.records(contract);
    let outcome = call();
    let after = world.records(contract);
    let longest = world.max_life();
    for (key, (value, until)) in &after {
        let Some((old_value, old_until)) = before.get(key) else {
            assert_eq!(world.life_left(*until), longest, "new record {key:?}");
            continue;
        };
        let written = key == &INSTANCE || old_value != value || old_until != until;
        if !written {
            continue;
        }
        if world.life_left(*old_until) < longest - RENEW_AFTER_LEDGERS {
            assert_eq!(world.life_left(*until), longest, "{key:?} was due");
        } else {
            assert_eq!(until, old_until, "{key:?} was renewed before it was due");
        }
    }
    outcome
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
    // join goes first here, so it must renew the instance and the shop on
    // its own.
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
    // it must renew the instance and the shop on its own.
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
