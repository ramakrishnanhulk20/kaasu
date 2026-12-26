//! Many families at once: the records a join or a payment touches are fixed
//! by its own family, that family's plan number and its shop, plus the
//! contract-wide totals, whatever other families do before or in between.
//! Records are read from the ledger itself, value and life together.
//!
//! Not covered here: two transactions landing in the same ledger on the real
//! network, where touching a record the transaction did not name in advance
//! makes it fail (the live crowd run does that); the faucet and the desk,
//! which keep no running numbers; and how long records live (lifetimes.rs).

use std::collections::BTreeSet;

use acceptance::{standard_terms, terms, PlanKey, Records, World, ONE_DOLLAR, START_TIME};
use soroban_sdk::{xdr, Address};

/// The keys of the plan contract's records that are new, gone, or changed in
/// value or life. The instance is left out: every call reads it, and
/// lifetimes.rs checks it.
fn touched(before: &Records, after: &Records) -> BTreeSet<xdr::ScVal> {
    let mut keys: BTreeSet<xdr::ScVal> = after
        .iter()
        .filter(|(key, record)| before.get(*key) != Some(*record))
        .map(|(key, _)| key.clone())
        .collect();
    keys.extend(
        before
            .keys()
            .filter(|key| !after.contains_key(*key))
            .cloned(),
    );
    keys.remove(&xdr::ScVal::LedgerKeyContractInstance);
    keys
}

fn touched_by<R>(world: &World, call: impl FnOnce() -> R) -> (R, BTreeSet<xdr::ScVal>) {
    let before = world.records(&world.plan);
    let outcome = call();
    (outcome, touched(&before, &world.records(&world.plan)))
}

fn keys(world: &World, keys: &[PlanKey]) -> BTreeSet<xdr::ScVal> {
    keys.iter().map(|key| world.key(key)).collect()
}

fn pay(world: &World, family: &Address, id: u32) -> i128 {
    let month = world.next_month(family, id);
    world.plan().mock_all_auths().pay(family, &id, &month, &1)
}

/// The join must write the family's plan, its count and its shop, and may
/// write the totals. Nothing else.
fn assert_join_touched(
    world: &World,
    touched: &BTreeSet<xdr::ScVal>,
    family: &Address,
    id: u32,
    shop: &Address,
) {
    let must = keys(
        world,
        &[
            PlanKey::Plan(family.clone(), id),
            PlanKey::PlanCount(family.clone()),
            PlanKey::Shop(shop.clone()),
        ],
    );
    let mut may = must.clone();
    may.insert(world.key(&PlanKey::Counters));
    assert!(must.is_subset(touched), "missing writes in {touched:?}");
    assert!(touched.is_subset(&may), "foreign records in {touched:?}");
}

// C22
#[test]
fn a_join_touches_the_same_records_whether_it_comes_first_or_after_five_others() {
    let terms = standard_terms();

    let alone = World::new();
    let family = alone.party(1);
    let shop = alone.party(2);
    let (number, first) = touched_by(&alone, || alone.open_plan(&family, &shop, &terms));
    assert_eq!(number, 1);
    assert_join_touched(&alone, &first, &family, 1, &shop);

    // The same family and shop, in a world where five families came first.
    // Some of them use the same shop, and they all pay before it joins.
    let crowded = World::new();
    for n in 0..5 {
        let other = crowded.party(10 + n);
        let other_shop = if n % 2 == 0 {
            crowded.party(2)
        } else {
            crowded.party(20 + n)
        };
        crowded.claim_dollars(&other);
        assert_eq!(crowded.open_plan(&other, &other_shop, &terms), 1);
        pay(&crowded, &other, 1);
    }
    let family = crowded.party(1);
    let shop = crowded.party(2);
    let (number, after_crowd) = touched_by(&crowded, || crowded.open_plan(&family, &shop, &terms));
    assert_eq!(number, 1);
    assert_eq!(
        after_crowd, first,
        "the same join touched other records after the crowd"
    );
}

// C1, C22
#[test]
fn a_payment_touches_only_its_family_plan_its_shop_and_the_totals() {
    let world = World::new();
    let terms = terms(100 * ONE_DOLLAR, 5, 60, 0);
    let family = world.party(1);
    let shop = world.party(2);
    world.claim_dollars(&family);
    assert_eq!(world.open_plan(&family, &shop, &terms), 1);
    let expected = keys(
        &world,
        &[
            PlanKey::Plan(family.clone(), 1),
            PlanKey::Shop(shop.clone()),
            PlanKey::Counters,
        ],
    );
    let own = [
        world.key(&PlanKey::Plan(family.clone(), 1)),
        world.key(&PlanKey::PlanCount(family.clone())),
    ];
    let own_records = |records: &Records| {
        own.iter()
            .map(|key| records.get(key).cloned())
            .collect::<Vec<_>>()
    };

    let crowd: Vec<(Address, Address)> = (0..5)
        .map(|n| {
            let other = world.party(10 + n);
            let other_shop = if n % 2 == 0 {
                shop.clone()
            } else {
                world.party(20 + n)
            };
            world.claim_dollars(&other);
            (other, other_shop)
        })
        .collect();

    // The family's own plan and count never move when anyone else acts.
    let crowd_acts = |act: &dyn Fn(&Address, &Address)| {
        for (other, other_shop) in &crowd {
            let before = own_records(&world.records(&world.plan));
            act(other, other_shop);
            assert_eq!(own_records(&world.records(&world.plan)), before);
        }
    };

    crowd_acts(&|other, other_shop| {
        world.open_plan(other, other_shop, &terms);
    });
    let (_, first) = touched_by(&world, || pay(&world, &family, 1));
    assert_eq!(first, expected);

    world.move_to(START_TIME + 60);
    crowd_acts(&|other, _| {
        pay(&world, other, 1);
    });
    let (_, second) = touched_by(&world, || pay(&world, &family, 1));
    assert_eq!(second, expected);

    world.move_to(START_TIME + 120);
    crowd_acts(&|other, other_shop| {
        assert_eq!(world.open_plan(other, other_shop, &terms), 2);
        pay(&world, other, 2);
    });
    let (_, third) = touched_by(&world, || pay(&world, &family, 1));
    assert_eq!(third, expected);

    // The family's own second plan, after the whole crowd.
    let new_shop = world.party(30);
    let (number, joined) = touched_by(&world, || world.open_plan(&family, &new_shop, &terms));
    assert_eq!(number, 2);
    assert_join_touched(&world, &joined, &family, 2, &new_shop);
}
