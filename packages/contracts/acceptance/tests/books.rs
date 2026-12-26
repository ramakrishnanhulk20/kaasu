//! The books over random sequences of 30 to 35 calls by 3 families and 2
//! shops: funding, withdrawing, joining with and without a bonus, paying,
//! leaving, time moving on, the gold price moving, and gold sent straight to
//! the contract. Each sequence opens with both shops funding and every
//! family joining, with random figures, so that most later calls land on a
//! pool or a plan. A plain model kept beside the contract predicts every
//! outcome and every figure. After every call, accepted or refused, each
//! total must equal the sum of its parts, the contract's real gold must equal
//! what it owes plus what it pools plus what was sent straight in, every
//! family's and every shop's gold must be accounted for, and no figure may
//! fall below zero. A refused call must change no record.
//!
//! Not covered here: who signs (every call here is fully signed; pool.rs and
//! leave.rs cover signatures), record lives, desks or oracles that
//! misbehave, G accounts, and the M4 calls. Proptest picks fresh sequences on
//! every run; a failure prints the shortest sequence that still fails.

use std::{cell::RefCell, collections::BTreeMap};

use acceptance::{refusal, terms, Snapshot, World, ONE_DOLLAR, ROUND_SECS, START_TIME};
use plan::{Error, Terms};
use proptest::{
    prelude::*,
    test_runner::{Config, TestCaseError, TestRunner},
};
use soroban_sdk::{
    token::TokenClient, Address, Env, Error as Raw, IntoVal, Symbol, TryFromVal, Val, Vec,
};

const ONE_GRAM: i128 = 10_000_000;
const FAMILIES: usize = 3;
const SHOPS: usize = 2;

/// Gold each shop holds before it funds anything.
const SHOP_GOLD: i128 = 10 * ONE_GRAM;

/// Gold an outsider holds to send straight to the contract.
const OUTSIDER_GOLD: i128 = 1_000 * ONE_GRAM;

const MONTHLY_USD: i128 = 10 * ONE_DOLLAR;
const PERIOD_SECS: u64 = 60;

/// Grams per dollar at a price of one dollar per troy ounce, 7 decimals for
/// the grams and 14 for the price: 31.1034768 * 10^7 * 10^14 / 10^7.
const GRAMS_TIMES_PRICE_PER_UNIT: i128 = 311_034_768 * 10_000_000;

/// The gold token's own refusal when an address spends more than it holds.
const TOKEN_BALANCE_TOO_LOW: u32 = 10;

const CASES: u32 = 32;

#[derive(Clone, Debug)]
enum Step {
    Fund {
        shop: usize,
        grams: i128,
    },
    Withdraw {
        shop: usize,
        grams: i128,
    },
    Join {
        family: usize,
        shop: usize,
        months: u32,
        bonus: i128,
    },
    Pay {
        family: usize,
        plan: Pick,
    },
    Leave {
        family: usize,
        plan: Pick,
    },
    Wait {
        secs: u64,
    },
    Price {
        price: i128,
    },
    SendStraightIn {
        grams: i128,
    },
}

/// Which of a family's plans a call names.
#[derive(Clone, Copy, Debug)]
enum Pick {
    /// The family's latest plan, or the one before it, and so on, counted
    /// by the model. Plans are scarce early on, so naming numbers at random
    /// would mostly find none.
    Back(u32),
    /// This number, which the family may not have.
    Number(u32),
}

impl Pick {
    /// The number named, once `Model::resolve` has turned a `Back` into one.
    fn number(self) -> u32 {
        match self {
            Pick::Number(number) => number,
            Pick::Back(_) => unreachable!("every pick is resolved before use"),
        }
    }
}

fn pick() -> impl Strategy<Value = Pick> {
    prop_oneof![
        6 => Just(Pick::Back(0)),
        2 => (1..=2_u32).prop_map(Pick::Back),
        1 => prop_oneof![Just(0_u32), 1..=6_u32].prop_map(Pick::Number),
    ]
}

/// Up to `most` grams, with the amounts that must be refused mixed in.
fn amount(most: i128) -> impl Strategy<Value = i128> {
    prop_oneof![
        1 => Just(i128::MIN),
        1 => Just(-1),
        1 => Just(0),
        1 => Just(1),
        8 => 1..=most,
    ]
}

fn join(family: impl Strategy<Value = usize>) -> impl Strategy<Value = Step> {
    (
        family,
        0..SHOPS,
        1..=3_u32,
        prop_oneof![Just(0), 1..=4 * ONE_GRAM],
    )
        .prop_map(|(family, shop, months, bonus)| Step::Join {
            family,
            shop,
            months,
            bonus,
        })
}

/// Both shops fund and every family joins, with random figures, so the
/// random calls that follow find pools and plans to work on.
fn opening() -> impl Strategy<Value = std::vec::Vec<Step>> {
    (
        [1..=8 * ONE_GRAM, 1..=8 * ONE_GRAM],
        [join(Just(0)), join(Just(1)), join(Just(2))],
    )
        .prop_map(|([first, second], joins)| {
            let mut steps = vec![
                Step::Fund {
                    shop: 0,
                    grams: first,
                },
                Step::Fund {
                    shop: 1,
                    grams: second,
                },
            ];
            steps.extend(joins);
            steps
        })
}

/// The opening, then 25 to 30 random calls.
fn sequence() -> impl Strategy<Value = std::vec::Vec<Step>> {
    (opening(), prop::collection::vec(step(), 25..=30)).prop_map(|(mut steps, rest)| {
        steps.extend(rest);
        steps
    })
}

fn step() -> impl Strategy<Value = Step> {
    let family = 0..FAMILIES;
    let shop = 0..SHOPS;
    prop_oneof![
        3 => (shop.clone(), amount(12 * ONE_GRAM))
            .prop_map(|(shop, grams)| Step::Fund { shop, grams }),
        2 => (shop, amount(4 * ONE_GRAM))
            .prop_map(|(shop, grams)| Step::Withdraw { shop, grams }),
        6 => join(family.clone()),
        6 => (family.clone(), pick()).prop_map(|(family, plan)| Step::Pay { family, plan }),
        4 => (family, pick()).prop_map(|(family, plan)| Step::Leave { family, plan }),
        2 => prop_oneof![1..=59_u64, Just(PERIOD_SECS), 61..=150_u64]
            .prop_map(|secs| Step::Wait { secs }),
        1 => (2_000 * 100_000_000_000_000_i128..=6_000 * 100_000_000_000_000_i128)
            .prop_map(|price| Step::Price { price }),
        1 => (1..=3 * ONE_GRAM).prop_map(|grams| Step::SendStraightIn { grams }),
    ]
}

fn plan_terms(months: u32, bonus: i128) -> Terms {
    terms(MONTHLY_USD, months, PERIOD_SECS, bonus)
}

#[derive(Clone, Debug)]
struct ModelPlan {
    shop: usize,
    terms: Terms,
    start: u64,
    paid: u32,
    grams: i128,
    bonus: i128,
    open: bool,
}

#[derive(Clone, Debug)]
struct ModelShop {
    hands: i128,
    free: i128,
    reserved: i128,
}

/// What the contract and the tokens should hold, worked out with nothing
/// but the interface sheet's rules.
#[derive(Clone, Debug)]
struct Model {
    now: u64,
    price: i128,
    plans: [std::vec::Vec<ModelPlan>; FAMILIES],
    at_home: [i128; FAMILIES],
    bought: [i128; FAMILIES],
    dollars: [i128; FAMILIES],
    shops: [ModelShop; SHOPS],
    sent_straight_in: i128,
}

fn refused(error: Error) -> Result<i128, Raw> {
    Err(refusal(error as u32))
}

impl Model {
    fn new() -> Self {
        Model {
            now: START_TIME,
            price: acceptance::LIVE_PRICE,
            plans: Default::default(),
            at_home: [0; FAMILIES],
            bought: [0; FAMILIES],
            dollars: [1_000 * ONE_DOLLAR; FAMILIES],
            shops: std::array::from_fn(|_| ModelShop {
                hands: SHOP_GOLD,
                free: 0,
                reserved: 0,
            }),
            sent_straight_in: 0,
        }
    }

    /// The step with each `Back` replaced by the number it names now.
    fn resolve(&self, step: &Step) -> Step {
        let named = |family: usize, plan: Pick| match plan {
            Pick::Back(back) => {
                Pick::Number((self.plans[family].len() as u32).saturating_sub(back))
            }
            number => number,
        };
        match *step {
            Step::Pay { family, plan } => Step::Pay {
                family,
                plan: named(family, plan),
            },
            Step::Leave { family, plan } => Step::Leave {
                family,
                plan: named(family, plan),
            },
            ref other => other.clone(),
        }
    }

    /// The outcome the plan contract must give, with the model moved on
    /// when it is accepted. `None` for steps that do not call the plan.
    fn expect(&mut self, step: &Step) -> Option<Result<i128, Raw>> {
        let outcome = match *step {
            Step::Fund { shop, grams } => {
                let shop = &mut self.shops[shop];
                if grams <= 0 {
                    refused(Error::BadAmount)
                } else if grams > shop.hands {
                    Err(refusal(TOKEN_BALANCE_TOO_LOW))
                } else {
                    shop.hands -= grams;
                    shop.free += grams;
                    Ok(shop.free)
                }
            }
            Step::Withdraw { shop, grams } => {
                let shop = &mut self.shops[shop];
                if grams <= 0 {
                    refused(Error::BadAmount)
                } else if grams > shop.free {
                    refused(Error::PoolTooSmall)
                } else {
                    shop.free -= grams;
                    shop.hands += grams;
                    Ok(shop.free)
                }
            }
            Step::Join {
                family,
                shop,
                months,
                bonus,
            } => {
                let pool = &mut self.shops[shop];
                if bonus > pool.free {
                    refused(Error::PoolTooSmall)
                } else {
                    pool.free -= bonus;
                    pool.reserved += bonus;
                    self.plans[family].push(ModelPlan {
                        shop,
                        terms: plan_terms(months, bonus),
                        start: self.now,
                        paid: 0,
                        grams: 0,
                        bonus,
                        open: true,
                    });
                    Ok(self.plans[family].len() as i128)
                }
            }
            Step::Pay { family, plan } => {
                let now = self.now;
                let grams = MONTHLY_USD * GRAMS_TIMES_PRICE_PER_UNIT / self.price;
                let Some(record) = plan
                    .number()
                    .checked_sub(1)
                    .and_then(|index| self.plans[family].get_mut(index as usize))
                else {
                    return Some(refused(Error::NoSuchPlan));
                };
                let end = record.start + u64::from(record.terms.months) * PERIOD_SECS;
                let due = record.start + u64::from(record.paid) * PERIOD_SECS;
                if !record.open {
                    refused(Error::PlanClosed)
                } else if record.paid >= record.terms.months {
                    refused(Error::AllPaid)
                } else if now >= end {
                    refused(Error::PaymentsOver)
                } else if now < due {
                    refused(Error::NotDueYet)
                } else {
                    record.grams += grams;
                    record.paid += 1;
                    self.bought[family] += grams;
                    self.dollars[family] -= MONTHLY_USD;
                    Ok(grams)
                }
            }
            Step::Leave { family, plan } => {
                let Some(record) = plan
                    .number()
                    .checked_sub(1)
                    .and_then(|index| self.plans[family].get_mut(index as usize))
                else {
                    return Some(refused(Error::NoSuchPlan));
                };
                if !record.open {
                    refused(Error::PlanClosed)
                } else {
                    let grams = record.grams;
                    let pool = &mut self.shops[record.shop];
                    pool.free += record.bonus;
                    pool.reserved -= record.bonus;
                    self.at_home[family] += grams;
                    record.grams = 0;
                    record.bonus = 0;
                    record.open = false;
                    Ok(grams)
                }
            }
            Step::Wait { secs } => {
                self.now += secs;
                return None;
            }
            Step::Price { price } => {
                self.price = price;
                return None;
            }
            Step::SendStraightIn { grams } => {
                self.sent_straight_in += grams;
                return None;
            }
        };
        Some(outcome)
    }
}

/// One world with its parties, all of them contract addresses.
struct Run {
    world: World,
    families: [Address; FAMILIES],
    shops: [Address; SHOPS],
    outsider: Address,
}

impl Run {
    fn new() -> Self {
        let world = World::new();
        let families: [Address; FAMILIES] = std::array::from_fn(|_| world.someone());
        let shops: [Address; SHOPS] = std::array::from_fn(|_| world.someone());
        let outsider = world.someone();
        for family in &families {
            world.claim_dollars(family);
        }
        for shop in &shops {
            world.mint_gold(shop, SHOP_GOLD);
        }
        world.mint_gold(&outsider, OUTSIDER_GOLD);
        Run {
            world,
            families,
            shops,
            outsider,
        }
    }

    fn snapshot(&self) -> Snapshot {
        let mut holders: std::vec::Vec<&Address> = self.families.iter().collect();
        holders.extend(&self.shops);
        holders.push(&self.outsider);
        holders.push(&self.world.plan);
        self.world.snapshot(&holders)
    }

    /// Calls the plan contract with every signature allowed and returns the
    /// network's own error on refusal, so the token's refusals show too.
    fn invoke<T: TryFromVal<Env, Val>>(&self, function: &str, args: Vec<Val>) -> Result<T, Raw> {
        let env = &self.world.env;
        env.mock_all_auths();
        match env.try_invoke_contract::<T, Raw>(&self.world.plan, &Symbol::new(env, function), args)
        {
            Ok(Ok(value)) => Ok(value),
            Err(Ok(error)) => Err(error),
            Ok(Err(_)) => panic!("{function} returned a value of another type"),
            Err(Err(_)) => unreachable!("a raw error always converts to itself"),
        }
    }

    fn perform(&self, step: &Step) -> Option<Result<i128, Raw>> {
        let world = &self.world;
        let env = &world.env;
        let outcome = match *step {
            Step::Fund { shop, grams } => {
                self.invoke::<i128>("fund_pool", (self.shops[shop].clone(), grams).into_val(env))
            }
            Step::Withdraw { shop, grams } => self.invoke::<i128>(
                "withdraw_pool",
                (self.shops[shop].clone(), grams).into_val(env),
            ),
            Step::Join {
                family,
                shop,
                months,
                bonus,
            } => self
                .invoke::<u32>(
                    "join",
                    (
                        self.families[family].clone(),
                        self.shops[shop].clone(),
                        plan_terms(months, bonus),
                    )
                        .into_val(env),
                )
                .map(i128::from),
            Step::Pay { family, plan } => self.invoke::<i128>(
                "pay",
                (self.families[family].clone(), plan.number(), 1_i128).into_val(env),
            ),
            Step::Leave { family, plan } => self.invoke::<i128>(
                "leave",
                (self.families[family].clone(), plan.number()).into_val(env),
            ),
            Step::Wait { secs } => {
                world.move_to(world.now() + secs);
                return None;
            }
            Step::Price { price } => {
                let now = world.now();
                world.oracle().set_price(&price, &(now - now % ROUND_SECS));
                return None;
            }
            Step::SendStraightIn { grams } => {
                TokenClient::new(env, &world.gold)
                    .mock_all_auths()
                    .transfer(&self.outsider, &world.plan, &grams);
                return None;
            }
        };
        Some(outcome)
    }

    /// The books, read from the contract's own records and the real gold,
    /// then compared with the model figure by figure.
    fn check(&self, model: &Model) -> Result<(), TestCaseError> {
        let world = &self.world;
        let contract = world.plan();
        let totals = contract.totals();
        let mut owed = 0;
        let mut shop_sums = [(0_i128, 0_i128, 0_u32); SHOPS];

        for (f, family) in self.families.iter().enumerate() {
            let count = contract.plan_count(family);
            prop_assert_eq!(count as usize, model.plans[f].len());
            let mut on_plans = 0;
            for (number, expected) in (1..=count).zip(&model.plans[f]) {
                let plan = contract.get_plan(family, &number);
                prop_assert!(plan.grams >= 0 && plan.bonus >= 0, "{plan:?}");
                if plan.open {
                    let s = self.shops.iter().position(|s| *s == plan.shop).unwrap();
                    owed += plan.grams;
                    on_plans += plan.grams;
                    shop_sums[s].0 += plan.grams;
                    shop_sums[s].1 += plan.bonus;
                    shop_sums[s].2 += 1;
                } else {
                    prop_assert_eq!(
                        (plan.grams, plan.bonus),
                        (0, 0),
                        "a closed plan holds nothing"
                    );
                }
                prop_assert_eq!(&plan.shop, &self.shops[expected.shop]);
                prop_assert_eq!(&plan.terms, &expected.terms);
                prop_assert_eq!(plan.start, expected.start);
                prop_assert_eq!(plan.paid, expected.paid);
                prop_assert_eq!(plan.grams, expected.grams);
                prop_assert_eq!(plan.bonus, expected.bonus);
                prop_assert_eq!(plan.open, expected.open);
            }
            let at_home = world.gold_of(family);
            prop_assert_eq!(at_home, model.at_home[f]);
            prop_assert_eq!(
                at_home + on_plans,
                model.bought[f],
                "family {} has lost or gained gold",
                f
            );
            prop_assert_eq!(world.usd_of(family), model.dollars[f]);
        }

        let mut pooled = 0;
        for (s, address) in self.shops.iter().enumerate() {
            let shop = contract.get_shop(address);
            let (shop_owed, reserved, open_plans) = shop_sums[s];
            prop_assert!(
                shop.free >= 0 && shop.reserved >= 0 && shop.owed >= 0,
                "{shop:?}"
            );
            prop_assert_eq!(shop.owed, shop_owed, "shop {} owed", s);
            prop_assert_eq!(shop.reserved, reserved, "shop {} reserved", s);
            prop_assert_eq!(shop.open_plans, open_plans, "shop {} open plans", s);
            prop_assert_eq!(shop.free, model.shops[s].free, "shop {} free", s);
            prop_assert_eq!(shop.reserved, model.shops[s].reserved);
            let hands = world.gold_of(address);
            prop_assert_eq!(hands, model.shops[s].hands);
            prop_assert_eq!(
                hands + shop.free + shop.reserved,
                SHOP_GOLD,
                "shop {} has lost or gained gold",
                s
            );
            pooled += shop.free + shop.reserved;
        }

        prop_assert!(totals.owed >= 0 && totals.pooled >= 0, "{totals:?}");
        prop_assert_eq!(totals.owed, owed, "total owed against the open plans");
        prop_assert_eq!(totals.pooled, pooled, "total pooled against the shops");
        prop_assert_eq!(totals.held, world.gold_of(&world.plan));
        prop_assert_eq!(
            totals.held,
            totals.owed + totals.pooled + model.sent_straight_in,
            "the real gold against what is owed, pooled and sent straight in"
        );
        Ok(())
    }
}

/// Counts, over the whole run, how often each kind of call ended each way,
/// so a run that never reached a case cannot pass unseen.
type Seen = RefCell<BTreeMap<(&'static str, String), u32>>;

/// "accepted", or the name of the refusal.
fn ending(outcome: &Result<i128, Raw>) -> String {
    match outcome {
        Ok(_) => "accepted".into(),
        Err(error) => match Error::try_from(*error) {
            Ok(named) => format!("{named:?}"),
            Err(_) if *error == refusal(TOKEN_BALANCE_TOO_LOW) => {
                "the token's balance refusal".into()
            }
            Err(_) => format!("{error:?}"),
        },
    }
}

fn kind(step: &Step) -> &'static str {
    match step {
        Step::Fund { .. } => "fund_pool",
        Step::Withdraw { .. } => "withdraw_pool",
        Step::Join { bonus: 0, .. } => "join without a bonus",
        Step::Join { .. } => "join with a bonus",
        Step::Pay { .. } => "pay",
        Step::Leave { .. } => "leave",
        Step::Wait { .. } | Step::Price { .. } | Step::SendStraightIn { .. } => "outside the plan",
    }
}

fn run_steps(steps: &[Step], seen: &Seen) -> Result<(), TestCaseError> {
    let run = Run::new();
    let mut model = Model::new();
    run.check(&model)?;
    for step in steps {
        let step = &model.resolve(step);
        // Any call the model and the contract disagree on fails the
        // comparison below, so a snapshot is needed only when the model
        // predicts a refusal.
        let expected = model.expect(step);
        let before = matches!(expected, Some(Err(_))).then(|| run.snapshot());
        let outcome = run.perform(step);
        prop_assert_eq!(&outcome, &expected, "{:?}", step);
        if let Some(outcome) = &outcome {
            *seen
                .borrow_mut()
                .entry((kind(step), ending(outcome)))
                .or_default() += 1;
        }
        if let Some(before) = before {
            prop_assert_eq!(
                run.snapshot(),
                before,
                "a refused {:?} changed a record",
                step
            );
        }
        run.check(&model)?;
    }
    Ok(())
}

// C2, C3, C9
#[test]
fn the_books_balance_after_every_call_in_random_sequences() {
    let seen = Seen::default();
    let mut runner = TestRunner::new(Config {
        cases: CASES,
        failure_persistence: None,
        ..Config::default()
    });
    runner
        .run(&sequence(), |steps| run_steps(&steps, &seen))
        .unwrap();

    // Only endings common enough to appear in every run are required: each
    // came up at least 13 times in every run measured while this was
    // written. A join without a bonus has nothing that could refuse it.
    let seen = seen.into_inner();
    let reached = [
        ("fund_pool", "accepted"),
        ("fund_pool", "BadAmount"),
        ("fund_pool", "the token's balance refusal"),
        ("withdraw_pool", "accepted"),
        ("withdraw_pool", "BadAmount"),
        ("withdraw_pool", "PoolTooSmall"),
        ("join without a bonus", "accepted"),
        ("join with a bonus", "accepted"),
        ("join with a bonus", "PoolTooSmall"),
        ("pay", "accepted"),
        ("pay", "NoSuchPlan"),
        ("pay", "PlanClosed"),
        ("leave", "accepted"),
        ("leave", "NoSuchPlan"),
        ("leave", "PlanClosed"),
    ];
    for (name, ending) in reached {
        assert!(
            seen.contains_key(&(name, ending.into())),
            "no {name} ended {ending} in {seen:?}"
        );
    }
}
