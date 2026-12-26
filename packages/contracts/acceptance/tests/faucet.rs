//! The faucet: one fixed claim per address, signed by the receiver.
//!
//! Not covered here: the deploy script handing the dollar's admin role to
//! the faucet and locking the issuer (C17, a testnet script), an account
//! with too little XLM to open a dollar line, an account that already has
//! a full dollar line, and Friendbot itself.

use acceptance::{call_signed, missing_signature, World};
use faucet::{Claimed, Error};
use soroban_sdk::{
    events::Event,
    symbol_short,
    testutils::{AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke},
    Address, IntoVal, Val, Vec,
};

/// 1,000 dollars in 7-decimal units, written out rather than read from the
/// contract so a wrong constant fails here.
const THOUSAND_DOLLARS: i128 = 10_000_000_000;

fn claim_signed_by_receiver(world: &World, to: &Address) -> Result<i128, Error> {
    let outcome = world
        .faucet()
        .mock_auths(&[MockAuth {
            address: to,
            invoke: &MockAuthInvoke {
                contract: &world.faucet,
                fn_name: "claim",
                args: (to.clone(),).into_val(&world.env),
                sub_invokes: &[],
            },
        }])
        .try_claim(to);
    match outcome {
        Ok(Ok(amount)) => Ok(amount),
        Err(Ok(error)) => Err(error),
        other => panic!("the faucet crashed: {other:?}"),
    }
}

// C16
#[test]
fn a_claim_gives_exactly_1000_dollars() {
    let world = World::new();
    let env = &world.env;
    let to = world.someone();

    let given = claim_signed_by_receiver(&world, &to);
    let claimed = Claimed {
        to: to.clone(),
        amount: THOUSAND_DOLLARS,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&world.faucet),
        [claimed.to_xdr(env, &world.faucet)]
    );

    assert_eq!(given, Ok(THOUSAND_DOLLARS));
    assert_eq!(world.usd_of(&to), THOUSAND_DOLLARS);
}

// C16
#[test]
fn a_second_claim_from_the_same_address_is_refused() {
    let world = World::new();
    let to = world.someone();

    assert_eq!(claim_signed_by_receiver(&world, &to), Ok(THOUSAND_DOLLARS));
    assert_eq!(
        claim_signed_by_receiver(&world, &to),
        Err(Error::AlreadyClaimed)
    );
    assert_eq!(world.usd_of(&to), THOUSAND_DOLLARS);

    let other = world.someone();
    assert_eq!(
        claim_signed_by_receiver(&world, &other),
        Ok(THOUSAND_DOLLARS)
    );
}

// C16
#[test]
fn a_claim_needs_the_receivers_own_signature() {
    let world = World::new();
    let env = &world.env;
    let to = world.someone();
    let stranger = world.someone();
    let args: Vec<Val> = (to.clone(),).into_val(env);
    let claim = MockAuthInvoke {
        contract: &world.faucet,
        fn_name: "claim",
        args: args.clone(),
        sub_invokes: &[],
    };

    let unsigned = call_signed::<i128>(env, &world.faucet, "claim", args.clone(), &[]);
    assert_eq!(unsigned, Err(missing_signature()));
    let by_stranger = call_signed::<i128>(
        env,
        &world.faucet,
        "claim",
        args,
        &[MockAuth {
            address: &stranger,
            invoke: &claim,
        }],
    );
    assert_eq!(by_stranger, Err(missing_signature()));
    assert_eq!(world.usd_of(&to), 0);
    assert_eq!(world.usd_of(&stranger), 0);

    assert_eq!(claim_signed_by_receiver(&world, &to), Ok(THOUSAND_DOLLARS));
}

// C16
#[test]
fn a_new_account_with_no_dollar_line_can_claim() {
    let world = World::new();
    let env = &world.env;
    let account = world.new_account();
    assert_eq!(world.dollar_line(&account), None);

    // A G address cannot carry a mock contract, so every signature is
    // allowed here and the signatures actually asked for are asserted.
    let given = world.faucet().mock_all_auths().claim(&account);
    assert_eq!(
        env.auths(),
        [(
            account.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    world.faucet.clone(),
                    symbol_short!("claim"),
                    (account.clone(),).into_val(env),
                )),
                sub_invocations: vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        world.usd.clone(),
                        symbol_short!("trust"),
                        (account.clone(),).into_val(env),
                    )),
                    sub_invocations: vec![],
                }],
            },
        )]
    );

    assert_eq!(given, THOUSAND_DOLLARS);
    assert_eq!(world.dollar_line(&account), Some(10_000_000_000_i64));
    assert_eq!(world.usd_of(&account), THOUSAND_DOLLARS);
}

// No section C invariant: the interface's config read.
#[test]
fn config_reports_the_test_dollar() {
    let world = World::new();
    assert_eq!(world.faucet().config(), world.usd);
}
