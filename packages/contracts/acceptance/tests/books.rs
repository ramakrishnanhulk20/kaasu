//! The books over random sequences of calls by 3 families and 2 shops:
//! funding, withdrawing, joining with and without a bonus, paying, leaving,
//! time moving on, the gold price moving, and gold sent straight to the
//! contract. A second test adds collection day: collecting, knocking,
//! answering, claiming a missed answer and releasing a bonus, with months
//! short enough that families reach the end of their plans and the close of
//! collection within a sequence. A payment made after its month still buys
//! gold but sends the plan's bonus back to the shop's free pool, and the
//! shop may take the bonus of a plan with a month missing from the second
//! that month is over. Each sequence opens with both shops funding
//! and every family joining, with random figures, so that most later calls
//! land on a pool or a plan. A plain model kept beside the contract predicts
//! every outcome and every figure. After every call, accepted or refused,
//! each total must equal the sum of its parts, the contract's real gold must
//! equal what it owes plus what it pools plus what was sent straight in,
//! every family's and every shop's gold must be accounted for, and no figure
//! may fall below zero. A refused call must change no record.
//!
//! Not covered here: who signs (every call here is fully signed; pool.rs,
//! leave.rs, collect.rs and knock.rs cover signatures), record lives, desks
//! or oracles that misbehave, G accounts, and month lengths other than one
//! minute. Proptest picks fresh sequences on every run; a failure prints the
//! shortest sequence that still fails.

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

/// A quarter of a one-minute month is 15 seconds, so the shop has the
/// 30-second floor to answer a knock.
const ANSWER_SECS: u64 = 30;

/// Mostly the right month, sometimes the one just paid or the one after.
fn slip() -> impl Strategy<Value = i32> {
    prop_oneof![6 => Just(0), 1 => Just(-1), 1 => Just(1)]
}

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
        /// How far the named month is from the next unpaid one.
        slip: i32,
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
    Collect {
        family: usize,
        plan: Pick,
        grams: Figure,
    },
    Knock {
        family: usize,
        plan: Pick,
    },
    Answer {
        family: usize,
        plan: Pick,
    },
    Claim {
        family: usize,
        plan: Pick,
    },
    Release {
        family: usize,
        plan: Pick,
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
    /// A plan with an open knock, counted by the model: this family's, or
    /// failing that the next family's that has one. Without any, the
    /// family's latest plan. Knocks are few and answers must come within
    /// 30 seconds, so plans named at random would rarely meet one in time.
    Knocked,
    /// In the same way, an open plan paid in full with a bonus and no open
    /// knock: one a family could knock on, or a shop could release.
    Waiting,
    /// In the same way, an open plan that still holds a bonus and still
    /// runs, but whose next unpaid month is over: a payment on it now is
    /// late. Only plans of more than a month with a bonus can fall behind,
    /// and only across a long wait, so plans named at random would rarely
    /// be one.
    Behind,
}

impl Pick {
    /// The number named, once `Model::resolve` has turned a `Back` into one.
    fn number(self) -> u32 {
        match self {
            Pick::Number(number) => number,
            Pick::Back(_) | Pick::Knocked | Pick::Waiting | Pick::Behind => {
                unreachable!("every pick is resolved before use")
            }
        }
    }
}

/// The grams a collection names.
#[derive(Clone, Copy, Debug)]
enum Figure {
    /// The payout the model expects for the plan named, give or take this
    /// much.
    Payout(i128),
    /// This figure.
    Grams(i128),
}

impl Figure {
    /// The figure named, once `Model::resolve` has worked it out.
    fn grams(self) -> i128 {
        match self {
            Figure::Grams(grams) => grams,
            Figure::Payout(_) => unreachable!("every figure is resolved before use"),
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

/// Mostly a plan with an open knock, sometimes any pick.
fn knocked_or_any() -> impl Strategy<Value = Pick> {
    prop_oneof![3 => Just(Pick::Knocked), 1 => pick()]
}

/// Mostly a plan waiting for collection day, sometimes any pick.
fn waiting_or_any() -> impl Strategy<Value = Pick> {
    prop_oneof![2 => Just(Pick::Waiting), 1 => pick()]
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
/// random calls that follow find pools and plans to work on. The first
/// family also opens a three-month plan backed by half the first shop's
/// funding, so every run has a plan that can fall behind with its bonus.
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
                Step::Join {
                    family: 0,
                    shop: 0,
                    months: 3,
                    bonus: (first + 1) / 2,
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
        6 => (family.clone(), pick(), slip())
            .prop_map(|(family, plan, slip)| Step::Pay { family, plan, slip }),
        2 => (family.clone(), slip()).prop_map(|(family, slip)| Step::Pay {
            family,
            plan: Pick::Behind,
            slip
        }),
        4 => (family, pick()).prop_map(|(family, plan)| Step::Leave { family, plan }),
        2 => prop_oneof![1..=59_u64, Just(PERIOD_SECS), 61..=150_u64]
            .prop_map(|secs| Step::Wait { secs }),
        1 => (2_000 * 100_000_000_000_000_i128..=6_000 * 100_000_000_000_000_i128)
            .prop_map(|price| Step::Price { price }),
        1 => (1..=3 * ONE_GRAM).prop_map(|grams| Step::SendStraightIn { grams }),
    ]
}

/// A join for collection day: mostly one-month plans with a bonus, so that
/// families reach the end of their plans within a sequence.
fn collection_join(family: impl Strategy<Value = usize>) -> impl Strategy<Value = Step> {
    (
        family,
        0..SHOPS,
        prop_oneof![3 => Just(1_u32), 1 => 2..=3_u32],
        prop_oneof![1 => Just(0), 3 => 1..=2 * ONE_GRAM],
    )
        .prop_map(|(family, shop, months, bonus)| Step::Join {
            family,
            shop,
            months,
            bonus,
        })
}

/// Both shops fund at least 4 grams, the first family opens a three-month
/// plan with a bonus that nobody pays yet, so every run has a plan that can
/// fall behind with its bonus, every family joins for collection day, then
/// every family pays its latest plan once, so one-month plans are paid in
/// full from the start.
fn collection_opening() -> impl Strategy<Value = std::vec::Vec<Step>> {
    (
        [4 * ONE_GRAM..=8 * ONE_GRAM, 4 * ONE_GRAM..=8 * ONE_GRAM],
        [
            collection_join(Just(0)),
            collection_join(Just(1)),
            collection_join(Just(2)),
        ],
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
                Step::Join {
                    family: 0,
                    shop: 0,
                    months: 3,
                    bonus: ONE_GRAM,
                },
            ];
            steps.extend(joins);
            steps.extend((0..FAMILIES).map(|family| Step::Pay {
                family,
                plan: Pick::Back(0),
                slip: 0,
            }));
            steps
        })
}

/// The collection opening, then 40 to 46 random calls of every kind.
fn collection_sequence() -> impl Strategy<Value = std::vec::Vec<Step>> {
    (
        collection_opening(),
        prop::collection::vec(collection_step(), 40..=46),
    )
        .prop_map(|(mut steps, rest)| {
            steps.extend(rest);
            steps
        })
}

/// One of the five collection-day calls on a family's plan.
fn collection_call() -> impl Strategy<Value = Step> {
    let on_plan = || (0..FAMILIES, pick());
    prop_oneof![
        2 => (
            on_plan(),
            prop_oneof![6 => Just(0_i128), 1 => Just(1), 1 => Just(-1)]
        )
            .prop_map(|((family, plan), off)| Step::Collect {
                family,
                plan,
                grams: Figure::Payout(off),
            }),
        5 => (0..FAMILIES, waiting_or_any())
            .prop_map(|(family, plan)| Step::Knock { family, plan }),
        3 => (0..FAMILIES, prop_oneof![Just(Pick::Knocked), pick()])
            .prop_map(|(family, plan)| Step::Answer { family, plan }),
        5 => (0..FAMILIES, knocked_or_any())
            .prop_map(|(family, plan)| Step::Claim { family, plan }),
        3 => (0..FAMILIES, waiting_or_any())
            .prop_map(|(family, plan)| Step::Release { family, plan }),
    ]
}

fn collection_step() -> impl Strategy<Value = Step> {
    let family = 0..FAMILIES;
    let shop = 0..SHOPS;
    prop_oneof![
        2 => (shop.clone(), amount(12 * ONE_GRAM))
            .prop_map(|(shop, grams)| Step::Fund { shop, grams }),
        1 => (shop, amount(4 * ONE_GRAM))
            .prop_map(|(shop, grams)| Step::Withdraw { shop, grams }),
        2 => collection_join(family.clone()),
        5 => (family.clone(), pick(), slip())
            .prop_map(|(family, plan, slip)| Step::Pay { family, plan, slip }),
        2 => (family.clone(), slip()).prop_map(|(family, slip)| Step::Pay {
            family,
            plan: Pick::Behind,
            slip
        }),
        1 => (family, pick()).prop_map(|(family, plan)| Step::Leave { family, plan }),
        20 => collection_call(),
        6 => prop_oneof![
            3 => 1..=29_u64,
            1 => Just(ANSWER_SECS),
            1 => 31..=59_u64,
            1 => Just(PERIOD_SECS),
            2 => 61..=150_u64
        ]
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
    knocked_at: Option<u64>,
    answered_at: Option<u64>,
    open: bool,
}

impl ModelPlan {
    /// `start + months * period`.
    fn end(&self) -> u64 {
        self.start + u64::from(self.terms.months) * PERIOD_SECS
    }

    /// The first second after the next unpaid month: a payment for it from
    /// here on is late, and with it missing the shop may take the bonus back.
    fn next_month_over(&self) -> u64 {
        self.start + u64::from(self.paid + 1) * PERIOD_SECS
    }

    fn all_paid(&self) -> bool {
        self.paid == self.terms.months
    }

    fn knocked(&self) -> bool {
        self.open && self.knocked_at.is_some()
    }

    fn waiting(&self) -> bool {
        self.open && self.all_paid() && self.bonus > 0 && self.knocked_at.is_none()
    }

    fn behind(&self, now: u64) -> bool {
        self.open && self.bonus > 0 && now >= self.next_month_over() && now < self.end()
    }

    fn close(&mut self) {
        self.grams = 0;
        self.bonus = 0;
        self.knocked_at = None;
        self.open = false;
    }
}

#[derive(Clone, Debug)]
struct ModelShop {
    hands: i128,
    free: i128,
    reserved: i128,
    /// Families' grams this shop has collected.
    received: i128,
    /// Bonus grams families have claimed from this shop.
    bonus_lost: i128,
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
    /// Grams each family has handed to a shop by collecting.
    given: [i128; FAMILIES],
    /// Bonus grams each family has claimed.
    won: [i128; FAMILIES],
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
            given: [0; FAMILIES],
            won: [0; FAMILIES],
            shops: std::array::from_fn(|_| ModelShop {
                hands: SHOP_GOLD,
                free: 0,
                reserved: 0,
                received: 0,
                bonus_lost: 0,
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
            Step::Knock {
                family,
                plan: Pick::Waiting,
            } => {
                let (family, number) = self.first(family, ModelPlan::waiting);
                Step::Knock {
                    family,
                    plan: Pick::Number(number),
                }
            }
            Step::Release {
                family,
                plan: Pick::Waiting,
            } => {
                let (family, number) = self.first(family, ModelPlan::waiting);
                Step::Release {
                    family,
                    plan: Pick::Number(number),
                }
            }
            Step::Answer {
                family,
                plan: Pick::Knocked,
            } => {
                let (family, number) = self.first(family, ModelPlan::knocked);
                Step::Answer {
                    family,
                    plan: Pick::Number(number),
                }
            }
            Step::Claim {
                family,
                plan: Pick::Knocked,
            } => {
                let (family, number) = self.first(family, ModelPlan::knocked);
                Step::Claim {
                    family,
                    plan: Pick::Number(number),
                }
            }
            Step::Pay {
                family,
                plan: Pick::Behind,
                slip,
            } => {
                let (family, number) = self.first(family, |plan| plan.behind(self.now));
                Step::Pay {
                    family,
                    plan: Pick::Number(number),
                    slip,
                }
            }
            Step::Pay { family, plan, slip } => Step::Pay {
                family,
                plan: named(family, plan),
                slip,
            },
            Step::Leave { family, plan } => Step::Leave {
                family,
                plan: named(family, plan),
            },
            Step::Collect {
                family,
                plan,
                grams,
            } => {
                let plan = named(family, plan);
                let grams = match grams {
                    Figure::Payout(off) => Figure::Grams(self.payout(family, plan.number()) + off),
                    exact => exact,
                };
                Step::Collect {
                    family,
                    plan,
                    grams,
                }
            }
            Step::Knock { family, plan } => Step::Knock {
                family,
                plan: named(family, plan),
            },
            Step::Answer { family, plan } => Step::Answer {
                family,
                plan: named(family, plan),
            },
            Step::Claim { family, plan } => Step::Claim {
                family,
                plan: named(family, plan),
            },
            Step::Release { family, plan } => Step::Release {
                family,
                plan: named(family, plan),
            },
            ref other => other.clone(),
        }
    }

    /// The first plan that passes `test`, this family's first, as the
    /// family and the plan's number. Without any, this family and its
    /// latest plan.
    fn first(&self, family: usize, test: impl Fn(&ModelPlan) -> bool) -> (usize, u32) {
        (0..FAMILIES)
            .map(|offset| (family + offset) % FAMILIES)
            .find_map(|f| {
                self.plans[f]
                    .iter()
                    .position(&test)
                    .map(|index| (f, index as u32 + 1))
            })
            .unwrap_or((family, self.plans[family].len() as u32))
    }

    /// Names a payment on a plan that still holds a bonus by whether it
    /// falls within the month it pays. `None` for every other step.
    fn bonus_payment(&self, step: &Step) -> Option<&'static str> {
        let Step::Pay { family, plan, .. } = *step else {
            return None;
        };
        let record = plan
            .number()
            .checked_sub(1)
            .and_then(|index| self.plans[family].get(index as usize))?;
        (record.bonus > 0).then(|| {
            if self.now < record.next_month_over() {
                "pay on time with a bonus"
            } else {
                "pay late with a bonus"
            }
        })
    }

    /// The family's plan `number`'s grams, plus its bonus when every month
    /// was paid. 0 for a plan the family does not have.
    fn payout(&self, family: usize, number: u32) -> i128 {
        number
            .checked_sub(1)
            .and_then(|index| self.plans[family].get(index as usize))
            .map_or(0, |record| {
                record.grams + if record.all_paid() { record.bonus } else { 0 }
            })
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
                        knocked_at: None,
                        answered_at: None,
                        open: true,
                    });
                    Ok(self.plans[family].len() as i128)
                }
            }
            Step::Pay { family, plan, slip } => {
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
                } else if slip != 0 {
                    refused(Error::WrongMonth)
                } else if now >= end {
                    refused(Error::PaymentsOver)
                } else if now < due {
                    refused(Error::NotDueYet)
                } else {
                    if now >= record.next_month_over() {
                        let pool = &mut self.shops[record.shop];
                        pool.free += record.bonus;
                        pool.reserved -= record.bonus;
                        record.bonus = 0;
                    }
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
                    record.close();
                    Ok(grams)
                }
            }
            Step::Collect {
                family,
                plan,
                grams,
            } => {
                let Some(record) = plan
                    .number()
                    .checked_sub(1)
                    .and_then(|index| self.plans[family].get_mut(index as usize))
                else {
                    return Some(refused(Error::NoSuchPlan));
                };
                let bonus_paid = if record.all_paid() { record.bonus } else { 0 };
                let payout = record.grams + bonus_paid;
                if !record.open {
                    refused(Error::PlanClosed)
                } else if payout <= 0 {
                    refused(Error::NothingSaved)
                } else if grams.grams() != payout {
                    refused(Error::WrongAmount)
                } else {
                    let shop = &mut self.shops[record.shop];
                    shop.reserved -= record.bonus;
                    shop.free += record.bonus - bonus_paid;
                    shop.hands += payout;
                    shop.received += record.grams;
                    self.given[family] += record.grams;
                    record.close();
                    Ok(payout)
                }
            }
            Step::Knock { family, plan } => {
                let now = self.now;
                let Some(record) = plan
                    .number()
                    .checked_sub(1)
                    .and_then(|index| self.plans[family].get_mut(index as usize))
                else {
                    return Some(refused(Error::NoSuchPlan));
                };
                if !record.open {
                    refused(Error::PlanClosed)
                } else if !record.all_paid() {
                    refused(Error::NotAllPaid)
                } else if record.bonus == 0 {
                    refused(Error::NoBonus)
                } else if record.knocked_at.is_some() {
                    refused(Error::AlreadyKnocked)
                } else if now < record.end() {
                    refused(Error::TooEarly)
                } else if now >= record.end() + 4 * ANSWER_SECS {
                    refused(Error::TooLate)
                } else {
                    record.knocked_at = Some(now);
                    Ok(i128::from(now + ANSWER_SECS))
                }
            }
            Step::Answer { family, plan } => {
                let now = self.now;
                let Some(record) = plan
                    .number()
                    .checked_sub(1)
                    .and_then(|index| self.plans[family].get_mut(index as usize))
                else {
                    return Some(refused(Error::NoSuchPlan));
                };
                match record.knocked_at {
                    _ if !record.open => refused(Error::PlanClosed),
                    None => refused(Error::NoKnock),
                    Some(at) if now >= at + ANSWER_SECS => refused(Error::TooLate),
                    Some(_) => {
                        record.knocked_at = None;
                        record.answered_at = Some(now);
                        Ok(0)
                    }
                }
            }
            Step::Claim { family, plan } => {
                let now = self.now;
                let Some(record) = plan
                    .number()
                    .checked_sub(1)
                    .and_then(|index| self.plans[family].get_mut(index as usize))
                else {
                    return Some(refused(Error::NoSuchPlan));
                };
                match record.knocked_at {
                    _ if !record.open => refused(Error::PlanClosed),
                    None => refused(Error::NoKnock),
                    Some(at) if now < at + ANSWER_SECS => refused(Error::TooEarly),
                    Some(_) => {
                        let sum = record.grams + record.bonus;
                        let shop = &mut self.shops[record.shop];
                        shop.reserved -= record.bonus;
                        shop.bonus_lost += record.bonus;
                        self.at_home[family] += sum;
                        self.won[family] += record.bonus;
                        record.close();
                        Ok(sum)
                    }
                }
            }
            Step::Release { family, plan } => {
                let now = self.now;
                let Some(record) = plan
                    .number()
                    .checked_sub(1)
                    .and_then(|index| self.plans[family].get_mut(index as usize))
                else {
                    return Some(refused(Error::NoSuchPlan));
                };
                let too_early = if record.all_paid() {
                    now < record.end() + 4 * ANSWER_SECS
                        || record.answered_at.is_some_and(|at| now < at + ANSWER_SECS)
                } else {
                    now < record.next_month_over()
                };
                if !record.open {
                    refused(Error::PlanClosed)
                } else if record.bonus == 0 {
                    refused(Error::NoBonus)
                } else if record.all_paid() && record.knocked_at.is_some() {
                    refused(Error::KnockOpen)
                } else if too_early {
                    refused(Error::TooEarly)
                } else {
                    let bonus = record.bonus;
                    let shop = &mut self.shops[record.shop];
                    shop.free += bonus;
                    shop.reserved -= bonus;
                    record.bonus = 0;
                    Ok(bonus)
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
            Step::Pay { family, plan, slip } => {
                let family = &self.families[family];
                let next = self.world.next_month(family, plan.number());
                let month = next.saturating_add_signed(slip);
                self.invoke::<i128>(
                    "pay",
                    (family.clone(), plan.number(), month, 1_i128).into_val(env),
                )
            }
            Step::Leave { family, plan } => self.invoke::<i128>(
                "leave",
                (self.families[family].clone(), plan.number()).into_val(env),
            ),
            Step::Collect {
                family,
                plan,
                grams,
            } => self.invoke::<i128>(
                "collect",
                (self.families[family].clone(), plan.number(), grams.grams()).into_val(env),
            ),
            Step::Knock { family, plan } => self
                .invoke::<u64>(
                    "knock",
                    (self.families[family].clone(), plan.number()).into_val(env),
                )
                .map(i128::from),
            Step::Answer { family, plan } => self
                .invoke::<()>(
                    "answer",
                    (self.families[family].clone(), plan.number()).into_val(env),
                )
                .map(|()| 0),
            Step::Claim { family, plan } => self.invoke::<i128>(
                "claim_missed",
                (self.families[family].clone(), plan.number()).into_val(env),
            ),
            Step::Release { family, plan } => self.invoke::<i128>(
                "release_bonus",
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
                prop_assert_eq!(plan.knocked_at, expected.knocked_at.unwrap_or(0));
                prop_assert_eq!(plan.answered_at, expected.answered_at.unwrap_or(0));
                prop_assert_eq!(plan.open, expected.open);
            }
            let at_home = world.gold_of(family);
            prop_assert_eq!(at_home, model.at_home[f]);
            prop_assert_eq!(
                at_home + on_plans,
                model.bought[f] - model.given[f] + model.won[f],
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
                SHOP_GOLD + model.shops[s].received - model.shops[s].bonus_lost,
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
        Step::Collect { .. } => "collect",
        Step::Knock { .. } => "knock",
        Step::Answer { .. } => "answer",
        Step::Claim { .. } => "claim_missed",
        Step::Release { .. } => "release_bonus",
        Step::Wait { .. } | Step::Price { .. } | Step::SendStraightIn { .. } => "outside the plan",
    }
}

fn run_steps(steps: &[Step], seen: &Seen) -> Result<(), TestCaseError> {
    let run = Run::new();
    let mut model = Model::new();
    run.check(&model)?;
    for step in steps {
        let step = &model.resolve(step);
        let bonus_payment = model.bonus_payment(step);
        // Any call the model and the contract disagree on fails the
        // comparison below, so a snapshot is needed only when the model
        // predicts a refusal.
        let expected = model.expect(step);
        let before = matches!(expected, Some(Err(_))).then(|| run.snapshot());
        let outcome = run.perform(step);
        prop_assert_eq!(&outcome, &expected, "{:?}", step);
        if let Some(outcome) = &outcome {
            let mut seen = seen.borrow_mut();
            *seen.entry((kind(step), ending(outcome))).or_default() += 1;
            if let Some(name) = bonus_payment {
                *seen.entry((name, ending(outcome))).or_default() += 1;
            }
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
    // came up at least 9 times in every one of eight runs measured when the
    // rule for late payments was added. A join without a bonus has nothing
    // that could refuse it.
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
        ("pay", "WrongMonth"),
        ("pay", "PlanClosed"),
        ("pay on time with a bonus", "accepted"),
        ("pay late with a bonus", "accepted"),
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

// C2, C3, C4, C6, C9, C14
#[test]
fn the_books_balance_after_every_call_in_random_sequences_with_collection_day() {
    let seen = Seen::default();
    let mut runner = TestRunner::new(Config {
        cases: CASES,
        failure_persistence: None,
        ..Config::default()
    });
    runner
        .run(&collection_sequence(), |steps| run_steps(&steps, &seen))
        .unwrap();

    // Only endings common enough to appear in every run are required: each
    // came up at least 3 times in every one of eight runs measured when the
    // rule for late payments was added, an accepted answer being the
    // rarest. The rarer refusals (a wrong figure, a late answer,
    // a knock already open, a release during a knock) have their own tests
    // in collect.rs and knock.rs.
    let seen = seen.into_inner();
    let reached = [
        ("pay", "accepted"),
        ("pay", "PlanClosed"),
        ("pay on time with a bonus", "accepted"),
        ("pay late with a bonus", "accepted"),
        ("leave", "accepted"),
        ("collect", "accepted"),
        ("collect", "NothingSaved"),
        ("collect", "PlanClosed"),
        ("knock", "accepted"),
        ("knock", "NotAllPaid"),
        ("knock", "NoBonus"),
        ("knock", "TooEarly"),
        ("knock", "TooLate"),
        ("knock", "PlanClosed"),
        ("answer", "accepted"),
        ("answer", "NoKnock"),
        ("answer", "PlanClosed"),
        ("claim_missed", "accepted"),
        ("claim_missed", "NoKnock"),
        ("claim_missed", "TooEarly"),
        ("claim_missed", "PlanClosed"),
        ("release_bonus", "accepted"),
        ("release_bonus", "NoBonus"),
        ("release_bonus", "TooEarly"),
        ("release_bonus", "PlanClosed"),
    ];
    for (name, ending) in reached {
        assert!(
            seen.contains_key(&(name, ending.into())),
            "no {name} ended {ending} in {seen:?}"
        );
    }
}
