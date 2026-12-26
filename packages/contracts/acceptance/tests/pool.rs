//! A shop's bonus pool: funding it, withdrawing from it, who must sign, and
//! joining with a bonus now that a pool can hold gold.
//!
//! Not covered here: what happens to a reserved bonus when a plan closes
//! (leave.rs, and the M4 calls that pay it out), random sequences of calls
//! (books.rs), a shop that is a G account or a contract with its own
//! signature rules, and a gold token that can freeze or seize balances.

use acceptance::{
    call_signed, missing_signature, refusal, standard_terms, terms, PlanKey, World, ONE_DOLLAR,
    RENEW_AFTER_LEDGERS,
};
use plan::{Error, Funded, Shop, Terms, Totals, Withdrawn};
use soroban_sdk::{
    events::Event,
    symbol_short,
    testutils::{AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke},
    token::TokenClient,
    Address, IntoVal, Symbol, Val, Vec,
};

const ONE_GRAM: i128 = 10_000_000;

/// The gold token's own refusal when an address spends more than it holds:
/// `BalanceError` in the Stellar Asset Contract's error table.
const TOKEN_BALANCE_TOO_LOW: u32 = 10;

fn fund(world: &World, shop: &Address, grams: i128) -> Result<i128, Error> {
    match world.plan().mock_all_auths().try_fund_pool(shop, &grams) {
        Ok(Ok(free)) => Ok(free),
        Err(Ok(error)) => Err(error),
        other => panic!("fund_pool crashed: {other:?}"),
    }
}

fn withdraw(world: &World, shop: &Address, grams: i128) -> Result<i128, Error> {
    match world
        .plan()
        .mock_all_auths()
        .try_withdraw_pool(shop, &grams)
    {
        Ok(Ok(free)) => Ok(free),
        Err(Ok(error)) => Err(error),
        other => panic!("withdraw_pool crashed: {other:?}"),
    }
}

fn try_join(world: &World, family: &Address, shop: &Address, terms: &Terms) -> Result<u32, Error> {
    match world.plan().mock_all_auths().try_join(family, shop, terms) {
        Ok(Ok(id)) => Ok(id),
        Err(Ok(error)) => Err(error),
        other => panic!("join crashed: {other:?}"),
    }
}

fn with_bonus(bonus_grams: i128) -> Terms {
    terms(100 * ONE_DOLLAR, 3, 60, bonus_grams)
}

/// Runs `call` with `signer` signing a funding of `shop`'s pool exactly as
/// the shop would: fund_pool, then the one gold transfer inside it.
fn with_funding_signed_by<R>(
    world: &World,
    signer: &Address,
    shop: &Address,
    grams: i128,
    call: impl FnOnce(&[MockAuth]) -> R,
) -> R {
    let env = &world.env;
    let transfer = [MockAuthInvoke {
        contract: &world.gold,
        fn_name: "transfer",
        args: (shop.clone(), world.plan.clone(), grams).into_val(env),
        sub_invokes: &[],
    }];
    let fund = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "fund_pool",
        args: (shop.clone(), grams).into_val(env),
        sub_invokes: &transfer,
    };
    call(&[MockAuth {
        address: signer,
        invoke: &fund,
    }])
}

// C2, C9
#[test]
fn funding_moves_exactly_the_grams_into_the_free_pool_and_the_totals() {
    let world = World::new();
    let env = &world.env;
    let shop = world.someone();
    world.mint_gold(&shop, 10 * ONE_GRAM);

    assert_eq!(fund(&world, &shop, 3 * ONE_GRAM), Ok(3 * ONE_GRAM));
    let funded = Funded {
        shop: shop.clone(),
        grams: 3 * ONE_GRAM,
        free: 3 * ONE_GRAM,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.plan),
        [funded.to_xdr(env, &world.plan)]
    );
    assert_eq!(world.gold_of(&shop), 7 * ONE_GRAM);
    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 3 * ONE_GRAM,
            reserved: 0,
            owed: 0,
            open_plans: 0,
        }
    );
    assert_eq!(
        world.plan().totals(),
        Totals {
            owed: 0,
            pooled: 3 * ONE_GRAM,
            held: 3 * ONE_GRAM,
        }
    );
    world.assert_books(&[], std::slice::from_ref(&shop));

    // A second funding adds to the first. The event carries the new pool.
    let odd = 2 * ONE_GRAM + 1;
    assert_eq!(fund(&world, &shop, odd), Ok(5 * ONE_GRAM + 1));
    let funded = Funded {
        shop: shop.clone(),
        grams: odd,
        free: 5 * ONE_GRAM + 1,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.plan),
        [funded.to_xdr(env, &world.plan)]
    );
    assert_eq!(world.gold_of(&shop), 5 * ONE_GRAM - 1);
    assert_eq!(world.gold_of(&world.plan), 5 * ONE_GRAM + 1);
    assert_eq!(world.plan().get_shop(&shop).free, 5 * ONE_GRAM + 1);
    assert_eq!(world.plan().totals().pooled, 5 * ONE_GRAM + 1);
    world.assert_books(&[], &[shop]);
}

// C9
#[test]
fn funding_or_withdrawing_minus_one_zero_or_the_smallest_number_is_refused() {
    let world = World::new();
    let shop = world.shop_with_pool(5 * ONE_GRAM);
    world.mint_gold(&shop, 5 * ONE_GRAM);
    let before = world.snapshot(&[&shop, &world.plan]);

    for grams in [-1, 0, i128::MIN] {
        assert_eq!(fund(&world, &shop, grams), Err(Error::BadAmount), "{grams}");
        assert_eq!(
            withdraw(&world, &shop, grams),
            Err(Error::BadAmount),
            "{grams}"
        );
        assert_eq!(world.snapshot(&[&shop, &world.plan]), before);
    }
    world.assert_books(&[], &[shop]);
}

// C2, C9
#[test]
fn funding_more_than_the_shop_holds_is_refused_by_the_gold_token() {
    let world = World::new();
    let env = &world.env;
    let shop = world.someone();
    let empty_handed = world.someone();
    world.mint_gold(&shop, 3 * ONE_GRAM);
    let before = world.snapshot(&[&shop, &empty_handed, &world.plan]);

    for (who, grams) in [(&shop, 3 * ONE_GRAM + 1), (&empty_handed, 1)] {
        let outcome = with_funding_signed_by(&world, who, who, grams, |auths| {
            call_signed::<i128>(
                env,
                &world.plan,
                "fund_pool",
                (who.clone(), grams).into_val(env),
                auths,
            )
        });
        assert_eq!(outcome, Err(refusal(TOKEN_BALANCE_TOO_LOW)), "{grams}");
        assert_eq!(world.snapshot(&[&shop, &empty_handed, &world.plan]), before);
    }

    // Everything the shop holds, to the last unit, is accepted.
    assert_eq!(fund(&world, &shop, 3 * ONE_GRAM), Ok(3 * ONE_GRAM));
    assert_eq!(world.gold_of(&shop), 0);
    world.assert_books(&[], &[shop, empty_handed]);
}

// C1, C10
#[test]
fn only_the_shops_own_signature_on_the_funding_and_its_transfer_counts() {
    let world = World::new();
    let env = &world.env;
    let shop = world.someone();
    let stranger = world.someone();
    world.mint_gold(&shop, 5 * ONE_GRAM);
    world.mint_gold(&stranger, 5 * ONE_GRAM);
    let grams = 2 * ONE_GRAM;
    let args: Vec<Val> = (shop.clone(), grams).into_val(env);
    let parties = [&shop, &stranger, &world.plan];
    let before = world.snapshot(&parties);

    // The shop signing the funding but not the transfer inside it.
    let fund_only = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "fund_pool",
        args: args.clone(),
        sub_invokes: &[],
    };
    let shop_signs_fund_only = [MockAuth {
        address: &shop,
        invoke: &fund_only,
    }];
    for signed in [&[][..], &shop_signs_fund_only[..]] {
        let outcome = call_signed::<i128>(env, &world.plan, "fund_pool", args.clone(), signed);
        assert_eq!(outcome, Err(missing_signature()));
        assert_eq!(world.snapshot(&parties), before);
    }
    let by_stranger = with_funding_signed_by(&world, &stranger, &shop, grams, |auths| {
        call_signed::<i128>(env, &world.plan, "fund_pool", args.clone(), auths)
    });
    assert_eq!(by_stranger, Err(missing_signature()));
    let for_another_amount = with_funding_signed_by(&world, &shop, &shop, grams + 1, |auths| {
        call_signed::<i128>(env, &world.plan, "fund_pool", args.clone(), auths)
    });
    assert_eq!(for_another_amount, Err(missing_signature()));
    assert_eq!(world.snapshot(&parties), before);

    let outcome = with_funding_signed_by(&world, &shop, &shop, grams, |auths| {
        world.plan().mock_auths(auths).try_fund_pool(&shop, &grams)
    });
    assert_eq!(
        env.auths(),
        [(
            shop.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    world.plan.clone(),
                    symbol_short!("fund_pool"),
                    args.clone(),
                )),
                sub_invocations: vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        world.gold.clone(),
                        symbol_short!("transfer"),
                        (shop.clone(), world.plan.clone(), grams).into_val(env),
                    )),
                    sub_invocations: vec![],
                }],
            },
        )]
    );
    assert_eq!(outcome, Ok(Ok(grams)));
    assert_eq!(world.gold_of(&shop), 3 * ONE_GRAM);
    assert_eq!(world.gold_of(&stranger), 5 * ONE_GRAM);
    world.assert_books(&[], &[shop, stranger]);
}

// C1, C10
#[test]
fn only_the_shops_own_signature_withdraws_from_its_pool() {
    let world = World::new();
    let env = &world.env;
    let shop = world.shop_with_pool(5 * ONE_GRAM);
    let other_shop = world.shop_with_pool(5 * ONE_GRAM);
    let stranger = world.someone();
    let grams = 2 * ONE_GRAM;
    let args: Vec<Val> = (shop.clone(), grams).into_val(env);
    let withdraw_pool = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "withdraw_pool",
        args: args.clone(),
        sub_invokes: &[],
    };
    let other_amount = MockAuthInvoke {
        contract: &world.plan,
        fn_name: "withdraw_pool",
        args: (shop.clone(), grams + 1).into_val(env),
        sub_invokes: &[],
    };
    let signed_by = |address| MockAuth {
        address,
        invoke: &withdraw_pool,
    };
    let parties = [&shop, &other_shop, &stranger, &world.plan];
    let before = world.snapshot(&parties);

    // Another shop is a stranger to this pool, however much it holds.
    for signed in [
        &[][..],
        &[signed_by(&stranger)][..],
        &[signed_by(&other_shop)][..],
        &[MockAuth {
            address: &shop,
            invoke: &other_amount,
        }][..],
    ] {
        let outcome = call_signed::<i128>(env, &world.plan, "withdraw_pool", args.clone(), signed);
        assert_eq!(outcome, Err(missing_signature()));
        assert_eq!(world.snapshot(&parties), before);
    }

    let outcome = world
        .plan()
        .mock_auths(&[signed_by(&shop)])
        .try_withdraw_pool(&shop, &grams);
    assert_eq!(
        env.auths(),
        [(
            shop.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    world.plan.clone(),
                    Symbol::new(env, "withdraw_pool"),
                    args.clone(),
                )),
                sub_invocations: vec![],
            },
        )]
    );
    assert_eq!(outcome, Ok(Ok(3 * ONE_GRAM)));
    assert_eq!(world.gold_of(&shop), grams);
    assert_eq!(world.gold_of(&other_shop), 0);
    assert_eq!(world.gold_of(&stranger), 0);
    assert_eq!(world.plan().get_shop(&other_shop).free, 5 * ONE_GRAM);
    world.assert_books(&[], &[shop, other_shop, stranger]);
}

// C2, C9
#[test]
fn withdrawing_takes_up_to_the_free_pool_to_the_last_unit() {
    let world = World::new();
    let env = &world.env;
    let shop = world.shop_with_pool(5 * ONE_GRAM);
    assert_eq!(world.gold_of(&shop), 0);
    let parties = [&shop, &world.plan];

    let before = world.snapshot(&parties);
    assert_eq!(
        withdraw(&world, &shop, 5 * ONE_GRAM + 1),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(world.snapshot(&parties), before);

    assert_eq!(withdraw(&world, &shop, 2 * ONE_GRAM), Ok(3 * ONE_GRAM));
    let withdrawn = Withdrawn {
        shop: shop.clone(),
        grams: 2 * ONE_GRAM,
        free: 3 * ONE_GRAM,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.plan),
        [withdrawn.to_xdr(env, &world.plan)]
    );
    assert_eq!(world.gold_of(&shop), 2 * ONE_GRAM);
    assert_eq!(world.gold_of(&world.plan), 3 * ONE_GRAM);
    assert_eq!(world.plan().totals().pooled, 3 * ONE_GRAM);
    world.assert_books(&[], std::slice::from_ref(&shop));

    let before = world.snapshot(&parties);
    assert_eq!(
        withdraw(&world, &shop, 3 * ONE_GRAM + 1),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(world.snapshot(&parties), before);

    assert_eq!(withdraw(&world, &shop, 3 * ONE_GRAM), Ok(0));
    let withdrawn = Withdrawn {
        shop: shop.clone(),
        grams: 3 * ONE_GRAM,
        free: 0,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.plan),
        [withdrawn.to_xdr(env, &world.plan)]
    );
    assert_eq!(world.gold_of(&shop), 5 * ONE_GRAM);
    assert_eq!(world.gold_of(&world.plan), 0);
    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 0,
            reserved: 0,
            owed: 0,
            open_plans: 0,
        }
    );

    let before = world.snapshot(&parties);
    assert_eq!(withdraw(&world, &shop, 1), Err(Error::PoolTooSmall));
    assert_eq!(world.snapshot(&parties), before);
    world.assert_books(&[], &[shop]);
}

// C2, C11
#[test]
fn a_reserved_bonus_cannot_be_withdrawn() {
    let world = World::new();
    let shop = world.shop_with_pool(5 * ONE_GRAM);
    let family = world.someone();
    let id = try_join(&world, &family, &shop, &with_bonus(3 * ONE_GRAM)).unwrap();
    let plan = world.plan().get_plan(&family, &id);
    let parties = [&shop, &family, &world.plan];

    let before = world.snapshot(&parties);
    assert_eq!(
        withdraw(&world, &shop, 2 * ONE_GRAM + 1),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(world.snapshot(&parties), before);

    assert_eq!(withdraw(&world, &shop, 2 * ONE_GRAM), Ok(0));
    let before = world.snapshot(&parties);
    assert_eq!(withdraw(&world, &shop, 1), Err(Error::PoolTooSmall));
    assert_eq!(world.snapshot(&parties), before);

    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 0,
            reserved: 3 * ONE_GRAM,
            owed: 0,
            open_plans: 1,
        }
    );
    assert_eq!(world.plan().get_plan(&family, &id), plan);
    assert_eq!(plan.bonus, 3 * ONE_GRAM);
    assert_eq!(world.gold_of(&world.plan), 3 * ONE_GRAM);
    assert_eq!(world.plan().totals().pooled, 3 * ONE_GRAM);
    world.assert_books(&[(family, id)], &[shop]);
}

// C1, C2
#[test]
fn one_shop_cannot_reach_another_shops_pool() {
    let world = World::new();
    let rich = world.shop_with_pool(5 * ONE_GRAM);
    let poor = world.shop_with_pool(ONE_GRAM);
    let family = world.someone();
    let rich_before = world.plan().get_shop(&rich);
    let parties = [&rich, &poor, &family, &world.plan];
    let before = world.snapshot(&parties);

    assert_eq!(
        withdraw(&world, &poor, ONE_GRAM + 1),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(
        try_join(&world, &family, &poor, &with_bonus(ONE_GRAM + 1)),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(world.snapshot(&parties), before);

    let id = try_join(&world, &family, &poor, &with_bonus(ONE_GRAM)).unwrap();
    assert_eq!(withdraw(&world, &poor, 1), Err(Error::PoolTooSmall));
    assert_eq!(world.plan().get_shop(&rich), rich_before);
    assert_eq!(world.gold_of(&poor), 0);
    world.assert_books(&[(family, id)], &[rich, poor]);
}

// C2
#[test]
fn gold_sent_straight_to_the_contract_joins_no_pool_and_cannot_be_withdrawn() {
    let world = World::new();
    let shop = world.someone();
    let family = world.someone();
    world.mint_gold(&shop, 5 * ONE_GRAM);
    TokenClient::new(&world.env, &world.gold)
        .mock_all_auths()
        .transfer(&shop, &world.plan, &(4 * ONE_GRAM));

    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 0,
            reserved: 0,
            owed: 0,
            open_plans: 0,
        }
    );
    assert_eq!(
        world.plan().totals(),
        Totals {
            owed: 0,
            pooled: 0,
            held: 4 * ONE_GRAM,
        }
    );
    let parties = [&shop, &family, &world.plan];
    let before = world.snapshot(&parties);
    assert_eq!(withdraw(&world, &shop, 1), Err(Error::PoolTooSmall));
    assert_eq!(
        try_join(&world, &family, &shop, &with_bonus(1)),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(world.snapshot(&parties), before);

    // Only gold that comes in through fund_pool counts.
    assert_eq!(fund(&world, &shop, ONE_GRAM), Ok(ONE_GRAM));
    assert_eq!(world.plan().totals().pooled, ONE_GRAM);
    assert_eq!(world.plan().totals().held, 5 * ONE_GRAM);
    assert_eq!(
        withdraw(&world, &shop, ONE_GRAM + 1),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(withdraw(&world, &shop, ONE_GRAM), Ok(0));
    assert_eq!(world.gold_of(&shop), ONE_GRAM);
    assert_eq!(world.gold_of(&world.plan), 4 * ONE_GRAM);
    world.assert_books(&[], &[shop]);
}

// C2, C8
#[test]
fn joining_with_a_bonus_reserves_exactly_that_much_of_the_free_pool() {
    let world = World::new();
    let shop = world.shop_with_pool(5 * ONE_GRAM);
    let [first, second, third] = [world.someone(), world.someone(), world.someone()];
    let parties = [&shop, &first, &second, &world.plan];

    let before = world.snapshot(&parties);
    assert_eq!(
        try_join(&world, &first, &shop, &with_bonus(5 * ONE_GRAM + 1)),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(world.snapshot(&parties), before);

    let first_id = try_join(&world, &first, &shop, &with_bonus(5 * ONE_GRAM)).unwrap();
    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 0,
            reserved: 5 * ONE_GRAM,
            owed: 0,
            open_plans: 1,
        }
    );
    assert_eq!(world.plan().get_plan(&first, &first_id).bonus, 5 * ONE_GRAM);
    assert_eq!(
        world.plan().totals(),
        Totals {
            owed: 0,
            pooled: 5 * ONE_GRAM,
            held: 5 * ONE_GRAM,
        }
    );

    // Two plans cannot promise the same gold.
    let before = world.snapshot(&parties);
    assert_eq!(
        try_join(&world, &second, &shop, &with_bonus(1)),
        Err(Error::PoolTooSmall)
    );
    assert_eq!(world.snapshot(&parties), before);

    world.mint_gold(&shop, 2 * ONE_GRAM);
    assert_eq!(fund(&world, &shop, 2 * ONE_GRAM), Ok(2 * ONE_GRAM));
    assert_eq!(
        try_join(&world, &second, &shop, &with_bonus(2 * ONE_GRAM + 1)),
        Err(Error::PoolTooSmall)
    );
    let second_id = try_join(&world, &second, &shop, &with_bonus(2 * ONE_GRAM)).unwrap();
    let third_id = try_join(&world, &third, &shop, &standard_terms()).unwrap();
    assert_eq!(
        world.plan().get_shop(&shop),
        Shop {
            free: 0,
            reserved: 7 * ONE_GRAM,
            owed: 0,
            open_plans: 3,
        }
    );
    assert_eq!(world.plan().get_plan(&third, &third_id).bonus, 0);
    assert_eq!(world.plan().totals().pooled, 7 * ONE_GRAM);
    world.assert_books(
        &[(first, first_id), (second, second_id), (third, third_id)],
        &[shop],
    );
}

// C22
#[test]
fn funding_and_withdrawing_touch_only_the_shop_and_the_totals() {
    let world = World::new();
    let shop = world.party(1);
    world.mint_gold(&shop, 10 * ONE_GRAM);
    let expected: std::collections::BTreeSet<_> = [PlanKey::Shop(shop.clone()), PlanKey::Counters]
        .iter()
        .map(|key| world.key(key))
        .collect();

    let (_, funded) = world.records_touched_by(|| fund(&world, &shop, 4 * ONE_GRAM));
    assert_eq!(funded, expected);

    // Other shops fund and withdraw, and families join them with bonuses.
    for n in 0..4 {
        let other = world.party(10 + n);
        world.mint_gold(&other, 3 * ONE_GRAM);
        assert_eq!(fund(&world, &other, 3 * ONE_GRAM), Ok(3 * ONE_GRAM));
        world.open_plan(&world.party(20 + n), &other, &with_bonus(ONE_GRAM));
        assert_eq!(withdraw(&world, &other, ONE_GRAM), Ok(ONE_GRAM));
    }

    let (_, withdrawn) = world.records_touched_by(|| withdraw(&world, &shop, ONE_GRAM));
    assert_eq!(withdrawn, expected);
    let (_, funded) = world.records_touched_by(|| fund(&world, &shop, ONE_GRAM));
    assert_eq!(funded, expected);
}

// C13
#[test]
fn the_pool_records_are_renewed_after_17_281_ledgers_and_not_at_17_280() {
    let world = World::new();
    let shop = world.someone();
    world.mint_gold(&shop, 10 * ONE_GRAM);
    let longest = world.max_life();
    let checked = |call: &dyn Fn() -> Result<i128, Error>| {
        world.with_life_rule_checked(&world.plan, call).unwrap();
    };
    let lives = || {
        let records = world.records(&world.plan);
        [
            world.key(&PlanKey::Shop(shop.clone())),
            world.key(&PlanKey::Counters),
            soroban_sdk::xdr::ScVal::LedgerKeyContractInstance,
        ]
        .map(|key| world.life_left(records[&key].1))
    };

    checked(&|| fund(&world, &shop, 4 * ONE_GRAM));
    assert_eq!(lives(), [longest; 3]);
    checked(&|| withdraw(&world, &shop, ONE_GRAM));

    world.advance_ledgers(RENEW_AFTER_LEDGERS);
    checked(&|| fund(&world, &shop, ONE_GRAM));
    assert_eq!(lives(), [longest - RENEW_AFTER_LEDGERS; 3]);

    world.advance_ledgers(1);
    checked(&|| withdraw(&world, &shop, ONE_GRAM));
    assert_eq!(lives(), [longest; 3]);
}
