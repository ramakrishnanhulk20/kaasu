//! Opening a plan: the limits on each term, both signatures, the stored
//! record, and each family's own plan numbers.
//!
//! Not covered here: a shop pool above zero (nothing can fund one until M4,
//! so every bonus above 0 is refused), record lives (lifetimes.rs), which
//! records a join touches (crowd.rs), and anything after a plan opens.

use acceptance::{
    call_signed, missing_signature, standard_terms, terms, World, ONE_DOLLAR, START_TIME,
};
use plan::{Config, Error, Joined, Plan, Shop, Terms, MAX_PERIOD_SECS};
use soroban_sdk::{
    events::Event,
    symbol_short,
    testutils::{AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke},
    Address, IntoVal, Val, Vec,
};

const THIRTY_DAYS: u64 = 2_592_000;

fn try_join(world: &World, family: &Address, shop: &Address, terms: &Terms) -> Result<u32, Error> {
    match world.plan().mock_all_auths().try_join(family, shop, terms) {
        Ok(Ok(id)) => Ok(id),
        Err(Ok(error)) => Err(error),
        other => panic!("join crashed: {other:?}"),
    }
}

/// Opens one plan per set of terms between fresh parties, and checks each
/// against the expected outcome.
fn assert_joins(world: &World, cases: &[(Terms, Result<(), Error>)]) {
    for (terms, expected) in cases {
        let outcome = try_join(world, &world.someone(), &world.someone(), terms).map(|_| ());
        assert_eq!(&outcome, expected, "{terms:?}");
    }
}

// C8, C9
#[test]
fn the_monthly_amount_must_be_above_zero() {
    let world = World::new();
    assert_joins(
        &world,
        &[
            (terms(1, 3, 60, 0), Ok(())),
            (terms(0, 3, 60, 0), Err(Error::BadTerms)),
            (terms(-1, 3, 60, 0), Err(Error::BadTerms)),
        ],
    );
}

// C8
#[test]
fn months_run_from_1_to_11() {
    let world = World::new();
    let monthly = 100 * ONE_DOLLAR;
    assert_joins(
        &world,
        &[
            (terms(monthly, 0, 60, 0), Err(Error::BadTerms)),
            (terms(monthly, 1, 60, 0), Ok(())),
            (terms(monthly, 11, 60, 0), Ok(())),
            (terms(monthly, 12, 60, 0), Err(Error::BadTerms)),
        ],
    );
}

// C8
#[test]
fn a_month_runs_from_5_seconds_to_30_days() {
    let world = World::new();
    let monthly = 100 * ONE_DOLLAR;
    assert_eq!(MAX_PERIOD_SECS, THIRTY_DAYS);
    assert_joins(
        &world,
        &[
            (terms(monthly, 3, 4, 0), Err(Error::BadTerms)),
            (terms(monthly, 3, 5, 0), Ok(())),
            (terms(monthly, 3, THIRTY_DAYS, 0), Ok(())),
            (terms(monthly, 3, THIRTY_DAYS + 1, 0), Err(Error::BadTerms)),
        ],
    );
}

// C8, C9
#[test]
fn a_bonus_cannot_be_below_zero() {
    let world = World::new();
    let monthly = 100 * ONE_DOLLAR;
    assert_joins(
        &world,
        &[
            (terms(monthly, 3, 60, 0), Ok(())),
            (terms(monthly, 3, 60, -1), Err(Error::BadTerms)),
        ],
    );
}

// C2, C8
#[test]
fn a_bonus_above_the_shops_free_pool_is_refused() {
    let world = World::new();
    let family = world.someone();
    let shop = world.someone();
    let monthly = 100 * ONE_DOLLAR;

    assert_eq!(
        try_join(&world, &family, &shop, &terms(monthly, 3, 60, 1)),
        Err(Error::PoolTooSmall)
    );
    let id = try_join(&world, &family, &shop, &terms(monthly, 3, 60, 0)).unwrap();
    let shop_record = world.plan().get_shop(&shop);
    assert_eq!(shop_record.free, 0);
    assert_eq!(shop_record.reserved, 0);
    world.assert_books(&[(family, id)], &[shop]);
}

// C8
#[test]
fn the_family_and_the_shop_cannot_be_the_same_address() {
    let world = World::new();
    let both = world.someone();
    assert_eq!(
        try_join(&world, &both, &both, &standard_terms()),
        Err(Error::SameParty)
    );
    assert_eq!(world.plan().get_shop(&both).open_plans, 0);
    assert_eq!(world.plan().plan_count(&both), 0);
}

// C8
#[test]
fn both_parties_sign_the_identical_full_arguments() {
    let world = World::new();
    let env = &world.env;
    let family = world.someone();
    let shop = world.someone();
    let terms = standard_terms();

    world.plan().mock_all_auths().join(&family, &shop, &terms);
    let signed = AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            world.plan.clone(),
            symbol_short!("join"),
            (family.clone(), shop.clone(), terms.clone()).into_val(env),
        )),
        sub_invocations: vec![],
    };
    let auths = env.auths();
    assert_eq!(auths.len(), 2, "{auths:?}");
    assert!(auths.contains(&(family, signed.clone())), "{auths:?}");
    assert!(auths.contains(&(shop, signed)), "{auths:?}");
}

// C8
#[test]
fn a_join_missing_either_signature_is_refused() {
    let world = World::new();
    let env = &world.env;
    let family = world.someone();
    let shop = world.someone();
    let terms = standard_terms();
    let args: Vec<Val> = (family.clone(), shop.clone(), terms.clone()).into_val(env);
    let join = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "join",
        args: args.clone(),
        sub_invokes: &[],
    };
    let family_signs = MockAuth {
        address: &family,
        invoke: &join,
    };
    let shop_signs = MockAuth {
        address: &shop,
        invoke: &join,
    };

    // The shop's signature on any other terms does not count for these.
    let mut richer = terms.clone();
    richer.monthly_usd += 1;
    let other_join = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "join",
        args: (family.clone(), shop.clone(), richer).into_val(env),
        sub_invokes: &[],
    };
    let shop_signs_other_terms = MockAuth {
        address: &shop,
        invoke: &other_join,
    };

    for signed in [
        &[][..],
        &[family_signs.clone()][..],
        &[shop_signs.clone()][..],
        &[family_signs.clone(), shop_signs_other_terms][..],
    ] {
        let outcome = call_signed::<u32>(env, &world.plan, "join", args.clone(), signed);
        assert_eq!(outcome, Err(missing_signature()));
    }
    assert_eq!(world.plan().get_shop(&shop).open_plans, 0);
    assert_eq!(world.plan().plan_count(&family), 0);

    let both = call_signed::<u32>(env, &world.plan, "join", args, &[family_signs, shop_signs]);
    assert_eq!(both, Ok(1), "refused joins must not use up plan numbers");
    assert_eq!(world.plan().plan_count(&family), 1);
}

// C2, C8
#[test]
fn the_stored_plan_matches_the_signed_terms_field_by_field() {
    let world = World::new();
    let env = &world.env;
    let family = world.someone();
    let shop = world.someone();
    let terms = terms(250 * ONE_DOLLAR, 11, 120, 0);
    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 0,
            reserved: 0,
            owed: 0,
            open_plans: 0,
        }
    );

    let id = world.open_plan(&family, &shop, &terms);
    let joined = Joined {
        family: family.clone(),
        shop: shop.clone(),
        plan: id,
        terms: terms.clone(),
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.plan),
        [joined.to_xdr(env, &world.plan)]
    );

    // The plan is filed under the family that joined, and only there.
    let stored: Plan = world.plan().get_plan(&family, &id);
    assert_eq!(
        world.plan().try_get_plan(&shop, &id),
        Err(Ok(Error::NoSuchPlan))
    );
    assert_eq!(stored.shop, shop);
    assert_eq!(stored.terms, terms);
    assert_eq!(stored.start, START_TIME);
    assert_eq!(stored.paid, 0);
    assert_eq!(stored.grams, 0);
    assert_eq!(stored.bonus, 0);
    assert_eq!(stored.knocked_at, None);
    assert_eq!(stored.answered_at, None);
    assert!(stored.open);

    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 0,
            reserved: 0,
            owed: 0,
            open_plans: 1,
        }
    );
    world.assert_books(&[(family, id)], &[shop]);
}

// C8, C22
#[test]
fn each_family_numbers_its_own_plans_from_1() {
    let world = World::new();
    let plans = world.plan();
    let shop = world.someone();
    let other_shop = world.someone();
    let first_family = world.someone();
    let second_family = world.someone();
    let never_seen = world.someone();

    assert_eq!(plans.plan_count(&first_family), 0);
    assert_eq!(
        plans.try_get_plan(&first_family, &1),
        Err(Ok(Error::NoSuchPlan))
    );

    // Two families each get a plan 1, at the same shop.
    assert_eq!(world.open_plan(&first_family, &shop, &standard_terms()), 1);
    assert_eq!(world.open_plan(&second_family, &shop, &standard_terms()), 1);
    // One family's second plan is its plan 2, whoever joined in between.
    assert_eq!(
        world.open_plan(&first_family, &other_shop, &standard_terms()),
        2
    );

    assert_eq!(plans.plan_count(&first_family), 2);
    assert_eq!(plans.plan_count(&second_family), 1);
    assert_eq!(plans.plan_count(&never_seen), 0);
    assert_eq!(plans.get_plan(&first_family, &1).shop, shop);
    assert_eq!(plans.get_plan(&first_family, &2).shop, other_shop);
    assert_eq!(plans.get_plan(&second_family, &1).shop, shop);
    for (family, id) in [
        (&first_family, 0),
        (&first_family, 3),
        (&second_family, 2),
        (&never_seen, 1),
    ] {
        assert_eq!(
            plans.try_get_plan(family, &id),
            Err(Ok(Error::NoSuchPlan)),
            "plan {id}"
        );
    }
    assert_eq!(plans.get_shop(&shop).open_plans, 2);
    assert_eq!(plans.get_shop(&other_shop).open_plans, 1);
}

// No section C invariant: the interface's config read.
#[test]
fn config_reports_the_addresses_fixed_at_deploy() {
    let world = World::new();
    assert_eq!(
        world.plan().config(),
        Config {
            gold: world.gold.clone(),
            desk: world.desk.clone(),
        }
    );
}
