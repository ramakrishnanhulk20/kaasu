//! Calls and checks the collection-day files share: pay, collect, knock,
//! answer, claim_missed and release_bonus, each made with every signature
//! allowed, with everything that must follow an accepted call, and the
//! check that a refused call changed nothing.

use core::fmt::Debug;

use plan::{
    Answered, BonusReleased, ClaimedMissed, Collected, Error, Knocked, Paid, Plan, Shop, Terms,
};
use soroban_sdk::{
    events::Event,
    symbol_short,
    testutils::{AuthorizedFunction, AuthorizedInvocation, Events},
    xdr, Address, Env, IntoVal, Symbol, Val, Vec,
};

use crate::{Call, World};

/// A call's outcome with the contract's own refusal named. A crash, a
/// missing signature or a value of another type fails the test.
pub fn named<T: Debug, C: Debug, I: Debug>(
    function: &str,
    outcome: Result<Result<T, C>, Result<Error, I>>,
) -> Result<T, Error> {
    match outcome {
        Ok(Ok(value)) => Ok(value),
        Err(Ok(error)) => Err(error),
        other => panic!("{function} crashed: {other:?}"),
    }
}

pub fn is_account(who: &Address) -> bool {
    matches!(who.into(), xdr::ScAddress::Account(_))
}

/// The first second after month `month` of `plan`, counting from 1:
/// `start + month * period_secs`. A payment for that month made at or after
/// it is late.
pub fn month_end(plan: &Plan, month: u32) -> u64 {
    plan.start + u64::from(month) * plan.terms.period_secs
}

impl World {
    /// The gold in an address's own hands. An account without a gold line
    /// has none.
    pub fn gold_at_home(&self, who: &Address) -> i128 {
        if is_account(who) {
            self.gold_line(who).map_or(0, i128::from)
        } else {
            self.gold_of(who)
        }
    }

    /// A new family holding the faucet's 1,000 dollars, with a plan at
    /// `shop`. Every signature is allowed.
    pub fn family_with_plan(&self, shop: &Address, terms: &Terms) -> (Address, u32) {
        let family = self.someone();
        self.claim_dollars(&family);
        let id = self.open_plan(&family, shop, terms);
        (family, id)
    }

    /// Makes `count` payments on the family's plan `id`, each within its own
    /// month, as `pay_on_time` does. Returns the grams saved.
    pub fn pay_months(&self, family: &Address, id: u32, count: u32) -> i128 {
        self.pay_on_time(&[(family, id, count)]);
        self.plan().get_plan(family, &id).grams
    }

    /// Makes each entry's number of payments on that family's plan, with
    /// every signature allowed, month by month across all entries. A month
    /// is paid at the current second when it has begun, otherwise the clock
    /// moves on to its first second; it never moves back. Every payment
    /// lands within its own month, so no bonus is lost: a month already
    /// over fails the test.
    pub fn pay_on_time(&self, entries: &[(&Address, u32, u32)]) {
        let most = entries.iter().map(|(_, _, count)| *count).max();
        for month in 1..=most.unwrap_or(0) {
            for (family, id, count) in entries {
                if month > *count {
                    continue;
                }
                let plan = self.plan().get_plan(family, id);
                let begins = month_end(&plan, month - 1);
                if self.now() < begins {
                    self.move_to(begins);
                }
                assert!(
                    self.now() < month_end(&plan, month),
                    "month {month} of plan {id} is over at {}",
                    self.now()
                );
                self.plan().mock_all_auths().pay(family, id, &month, &1);
            }
        }
    }

    /// Pays the next month of the family's plan `id` at the current second,
    /// with every signature allowed, and checks everything that must
    /// follow. The plan gains the grams bought and the month, and the shop
    /// owes them. When that month is already over, the bonus still reserved
    /// goes back to the shop's free pool in the same call: the plan's bonus
    /// becomes 0 and the shop's reserved pool falls by it, while the totals
    /// stay as they are for it. `Paid` is published, then `BonusReleased`
    /// only when a bonus moved. Returns the grams credited.
    pub fn assert_pays(&self, family: &Address, id: u32) -> i128 {
        let env = &self.env;
        let before = self.plan().get_plan(family, &id);
        let shop = before.shop.clone();
        let shop_before = self.plan().get_shop(&shop);
        let totals_before = self.plan().totals();
        let dollars_before = self.usd_of(family);
        let month = before.paid + 1;
        let lost = if self.now() >= month_end(&before, month) {
            before.bonus
        } else {
            0
        };

        let grams = self.plan().mock_all_auths().pay(family, &id, &month, &1);
        let events = env.events().all().filter_by_contract(&self.plan);

        assert!(grams > 0);
        let paid = Paid {
            family: family.clone(),
            plan: id,
            usd: before.terms.monthly_usd,
            grams,
            paid: month,
            saved: before.grams + grams,
        };
        let mut expected = vec![paid.to_xdr(env, &self.plan)];
        if lost > 0 {
            let released = BonusReleased {
                family: family.clone(),
                plan: id,
                shop: shop.clone(),
                bonus: lost,
            };
            expected.push(released.to_xdr(env, &self.plan));
        }
        assert_eq!(events, expected, "month {month} paid at {}", self.now());
        assert_eq!(
            self.plan().get_plan(family, &id),
            Plan {
                paid: month,
                grams: before.grams + grams,
                bonus: before.bonus - lost,
                ..before.clone()
            }
        );
        assert_eq!(
            self.plan().get_shop(&shop),
            Shop {
                free: shop_before.free + lost,
                reserved: shop_before.reserved - lost,
                owed: shop_before.owed + grams,
                ..shop_before
            }
        );
        let totals = self.plan().totals();
        assert_eq!(totals.owed, totals_before.owed + grams);
        assert_eq!(totals.pooled, totals_before.pooled);
        assert_eq!(totals.held, totals_before.held + grams);
        assert_eq!(
            self.usd_of(family),
            dollars_before - before.terms.monthly_usd
        );
        grams
    }

    pub fn pay(&self, family: &Address, id: u32) -> Result<i128, Error> {
        let month = self.next_month(family, id);
        named(
            "pay",
            self.plan()
                .mock_all_auths()
                .try_pay(family, &id, &month, &1),
        )
    }

    pub fn leave(&self, family: &Address, id: u32) -> Result<i128, Error> {
        named("leave", self.plan().mock_all_auths().try_leave(family, &id))
    }

    pub fn collect(&self, family: &Address, id: u32, grams: i128) -> Result<i128, Error> {
        named(
            "collect",
            self.plan()
                .mock_all_auths()
                .try_collect(family, &id, &grams),
        )
    }

    pub fn knock(&self, family: &Address, id: u32) -> Result<u64, Error> {
        named("knock", self.plan().mock_all_auths().try_knock(family, &id))
    }

    pub fn answer(&self, family: &Address, id: u32) -> Result<(), Error> {
        named(
            "answer",
            self.plan().mock_all_auths().try_answer(family, &id),
        )
    }

    pub fn claim_missed(&self, family: &Address, id: u32) -> Result<i128, Error> {
        named(
            "claim_missed",
            self.plan().mock_all_auths().try_claim_missed(family, &id),
        )
    }

    pub fn release_bonus(&self, family: &Address, id: u32) -> Result<i128, Error> {
        named(
            "release_bonus",
            self.plan().mock_all_auths().try_release_bonus(family, &id),
        )
    }

    /// Runs `call`, which must be refused with `expected`, and checks that
    /// no record of the plan contract and no balance of `holders` (contract
    /// addresses only) changed.
    pub fn assert_refused<T: Debug>(
        &self,
        holders: &[&Address],
        expected: Error,
        call: impl FnOnce() -> Result<T, Error>,
    ) {
        let before = self.snapshot(holders);
        let outcome = call();
        assert_eq!(
            outcome.as_ref().err(),
            Some(&expected),
            "at {}: {outcome:?}",
            self.now()
        );
        assert_eq!(self.snapshot(holders), before, "at {}", self.now());
    }

    /// What a party signed for `function` on the plan contract with these
    /// arguments, with the gold token's `trust` of `opener` inside when the
    /// call opens that account's gold line.
    pub fn signed<A: IntoVal<Env, Vec<Val>>>(
        &self,
        function: &str,
        args: A,
        opener: Option<&Address>,
    ) -> AuthorizedInvocation {
        let env = &self.env;
        let sub_invocations = opener
            .map(|who| AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    self.gold.clone(),
                    symbol_short!("trust"),
                    (who.clone(),).into_val(env),
                )),
                sub_invocations: vec![],
            })
            .into_iter()
            .collect();
        AuthorizedInvocation {
            function: AuthorizedFunction::Contract((
                self.plan.clone(),
                Symbol::new(env, function),
                args.into_val(env),
            )),
            sub_invocations,
        }
    }

    /// Checks that the last call called no contract but itself.
    fn assert_called_nothing_else(&self, function: &str, family: &Address, id: u32) {
        assert_eq!(
            self.calls(),
            [self.call(&self.plan, function, (family.clone(), id))],
            "{function} may call nothing"
        );
    }

    /// Checks the calls of a closing that sends `amount` to `to`: the
    /// closing call first, then only the gold token, whose `trust` of `to`
    /// and one transfer of `amount` are the only moves.
    fn assert_one_transfer_to(&self, closing: Call, to: &Address, amount: i128) {
        let calls = self.calls();
        assert_eq!(calls.first(), Some(&closing));
        assert!(
            calls[1..].iter().all(|made| made.contract == self.gold),
            "{} called something other than the gold token: {calls:?}",
            closing.function
        );
        let moves: std::vec::Vec<Call> = calls
            .iter()
            .filter(|made| made.function == "trust" || made.function == "transfer")
            .cloned()
            .collect();
        assert_eq!(
            moves,
            [
                self.call(&self.gold, "trust", (to.clone(),)),
                self.call(
                    &self.gold,
                    "transfer",
                    (self.plan.clone(), to.clone(), amount)
                ),
            ]
        );
    }

    /// Collects the family's plan `id` for exactly its payout, with every
    /// signature allowed, and checks everything that must follow: the
    /// payout is the grams saved plus the bonus still reserved when every
    /// month was paid; the shop gets exactly that and the family nothing;
    /// a bonus left behind goes to the shop's free pool; the shop's figures
    /// and the totals fall by exactly this plan's share; the plan stays as
    /// a closed, empty record with no knock; `Collected` is published; the
    /// family and the shop each sign only `collect` on the same three
    /// arguments, the shop with `trust` inside when that opens its gold
    /// line; and the only other calls are to the gold token, with one
    /// transfer of the payout. Returns the payout.
    pub fn assert_collects(&self, family: &Address, id: u32) -> i128 {
        let env = &self.env;
        let before = self.plan().get_plan(family, &id);
        assert!(before.open, "the plan must be open to test collecting");
        let shop = before.shop.clone();
        let bonus_paid = if before.paid == before.terms.months {
            before.bonus
        } else {
            0
        };
        let payout = before.grams + bonus_paid;
        let shop_before = self.plan().get_shop(&shop);
        let totals_before = self.plan().totals();
        let shop_home = self.gold_at_home(&shop);
        let family_home = self.gold_at_home(family);
        let opens_line = is_account(&shop) && self.gold_line(&shop).is_none();

        let paid_out = self.plan().mock_all_auths().collect(family, &id, &payout);
        let auths = env.auths();
        let events = env.events().all().filter_by_contract(&self.plan);
        self.assert_one_transfer_to(
            self.call(&self.plan, "collect", (family.clone(), id, payout)),
            &shop,
            payout,
        );

        assert_eq!(paid_out, payout);
        let collected = Collected {
            family: family.clone(),
            plan: id,
            shop: shop.clone(),
            grams: before.grams,
            bonus: bonus_paid,
        };
        assert_eq!(events, [collected.to_xdr(env, &self.plan)]);
        let args = (family.clone(), id, payout);
        let by_family = self.signed("collect", args.clone(), None);
        let by_shop = self.signed("collect", args, opens_line.then_some(&shop));
        assert_eq!(auths.len(), 2, "{auths:?}");
        assert!(auths.contains(&(family.clone(), by_family)), "{auths:?}");
        assert!(auths.contains(&(shop.clone(), by_shop)), "{auths:?}");

        assert_eq!(
            self.plan().get_plan(family, &id),
            Plan {
                grams: 0,
                bonus: 0,
                open: false,
                knocked_at: 0,
                ..before.clone()
            }
        );
        assert_eq!(self.gold_at_home(&shop), shop_home + payout);
        assert_eq!(self.gold_at_home(family), family_home);
        assert_eq!(
            self.plan().get_shop(&shop),
            Shop {
                free: shop_before.free + before.bonus - bonus_paid,
                reserved: shop_before.reserved - before.bonus,
                owed: shop_before.owed - before.grams,
                open_plans: shop_before.open_plans - 1,
            }
        );
        let totals = self.plan().totals();
        assert_eq!(totals.owed, totals_before.owed - before.grams);
        assert_eq!(totals.pooled, totals_before.pooled - bonus_paid);
        assert_eq!(totals.held, totals_before.held - payout);
        payout
    }

    /// Knocks on the family's plan `id`, with every signature allowed, and
    /// checks everything that must follow: the knock is stored at this
    /// second and nothing else changes; `Knocked` is published with the
    /// first second the shop is too late, `answer_secs` from now; the family
    /// signs only `knock`; and no other contract is called. Returns that
    /// second.
    pub fn assert_knocks(&self, family: &Address, id: u32, answer_secs: u64) -> u64 {
        let env = &self.env;
        let before = self.plan().get_plan(family, &id);
        let shop_before = self.plan().get_shop(&before.shop);
        let totals_before = self.plan().totals();
        let now = self.now();

        let answer_by = self.plan().mock_all_auths().knock(family, &id);
        let auths = env.auths();
        let events = env.events().all().filter_by_contract(&self.plan);
        self.assert_called_nothing_else("knock", family, id);

        assert_eq!(answer_by, now + answer_secs, "the knock at {now}");
        let knocked = Knocked {
            family: family.clone(),
            plan: id,
            shop: before.shop.clone(),
            answer_by,
        };
        assert_eq!(events, [knocked.to_xdr(env, &self.plan)]);
        assert_eq!(
            auths,
            [(
                family.clone(),
                self.signed("knock", (family.clone(), id), None)
            )]
        );
        assert_eq!(
            self.plan().get_plan(family, &id),
            Plan {
                knocked_at: now,
                ..before.clone()
            }
        );
        assert_eq!(self.plan().get_shop(&before.shop), shop_before);
        assert_eq!(self.plan().totals(), totals_before);
        answer_by
    }

    /// Answers the knock on the family's plan `id`, with every signature
    /// allowed, and checks everything that must follow: the knock is
    /// cleared, the answer is stored at this second and nothing else
    /// changes; `Answered` is published; the plan's shop signs only
    /// `answer`; and no other contract is called.
    pub fn assert_answers(&self, family: &Address, id: u32) {
        let env = &self.env;
        let before = self.plan().get_plan(family, &id);
        let shop = before.shop.clone();
        let shop_before = self.plan().get_shop(&shop);
        let totals_before = self.plan().totals();
        let now = self.now();

        self.plan().mock_all_auths().answer(family, &id);
        let auths = env.auths();
        let events = env.events().all().filter_by_contract(&self.plan);
        self.assert_called_nothing_else("answer", family, id);

        let answered = Answered {
            family: family.clone(),
            plan: id,
            shop: shop.clone(),
        };
        assert_eq!(events, [answered.to_xdr(env, &self.plan)]);
        assert_eq!(
            auths,
            [(
                shop.clone(),
                self.signed("answer", (family.clone(), id), None)
            )]
        );
        assert_eq!(
            self.plan().get_plan(family, &id),
            Plan {
                knocked_at: 0,
                answered_at: now,
                ..before.clone()
            }
        );
        assert_eq!(self.plan().get_shop(&shop), shop_before);
        assert_eq!(self.plan().totals(), totals_before);
    }

    /// Claims the missed answer on the family's plan `id`, with every
    /// signature allowed, and checks everything that must follow: the
    /// family gets the grams saved plus the bonus in one transfer and the
    /// shop nothing; the shop's figures and the totals fall by exactly this
    /// plan's grams and bonus; the plan stays as a closed, empty record with
    /// no knock; `ClaimedMissed` is published; the family signs only
    /// `claim_missed`, with `trust` inside when that opens its gold line;
    /// and the only other calls are to the gold token. Returns the sum.
    pub fn assert_claims(&self, family: &Address, id: u32) -> i128 {
        let env = &self.env;
        let before = self.plan().get_plan(family, &id);
        assert!(before.open, "the plan must be open to test a claim");
        let shop = before.shop.clone();
        let sum = before.grams + before.bonus;
        let shop_before = self.plan().get_shop(&shop);
        let totals_before = self.plan().totals();
        let shop_home = self.gold_at_home(&shop);
        let family_home = self.gold_at_home(family);
        let opens_line = is_account(family) && self.gold_line(family).is_none();

        let sent = self.plan().mock_all_auths().claim_missed(family, &id);
        let auths = env.auths();
        let events = env.events().all().filter_by_contract(&self.plan);
        self.assert_one_transfer_to(
            self.call(&self.plan, "claim_missed", (family.clone(), id)),
            family,
            sum,
        );

        assert_eq!(sent, sum);
        let claimed = ClaimedMissed {
            family: family.clone(),
            plan: id,
            shop: shop.clone(),
            grams: before.grams,
            bonus: before.bonus,
        };
        assert_eq!(events, [claimed.to_xdr(env, &self.plan)]);
        let signed = self.signed(
            "claim_missed",
            (family.clone(), id),
            opens_line.then_some(family),
        );
        assert_eq!(auths, [(family.clone(), signed)]);

        assert_eq!(
            self.plan().get_plan(family, &id),
            Plan {
                grams: 0,
                bonus: 0,
                open: false,
                knocked_at: 0,
                ..before.clone()
            }
        );
        assert_eq!(self.gold_at_home(family), family_home + sum);
        assert_eq!(self.gold_at_home(&shop), shop_home);
        assert_eq!(
            self.plan().get_shop(&shop),
            Shop {
                free: shop_before.free,
                reserved: shop_before.reserved - before.bonus,
                owed: shop_before.owed - before.grams,
                open_plans: shop_before.open_plans - 1,
            }
        );
        let totals = self.plan().totals();
        assert_eq!(totals.owed, totals_before.owed - before.grams);
        assert_eq!(totals.pooled, totals_before.pooled - before.bonus);
        assert_eq!(totals.held, totals_before.held - sum);
        sent
    }

    /// Releases the bonus of the family's plan `id`, with every signature
    /// allowed, and checks everything that must follow: the bonus moves
    /// from the shop's reserved pool to its free pool and the plan's bonus
    /// becomes 0; the plan stays open with its grams; no gold moves and no
    /// total changes; `BonusReleased` is published; the plan's shop signs
    /// only `release_bonus`; and no other contract is called. Returns the
    /// bonus.
    pub fn assert_releases(&self, family: &Address, id: u32) -> i128 {
        let env = &self.env;
        let before = self.plan().get_plan(family, &id);
        let shop = before.shop.clone();
        let shop_before = self.plan().get_shop(&shop);
        let totals_before = self.plan().totals();
        let shop_home = self.gold_at_home(&shop);
        let family_home = self.gold_at_home(family);

        let released = self.plan().mock_all_auths().release_bonus(family, &id);
        let auths = env.auths();
        let events = env.events().all().filter_by_contract(&self.plan);
        self.assert_called_nothing_else("release_bonus", family, id);

        assert_eq!(released, before.bonus);
        let event = BonusReleased {
            family: family.clone(),
            plan: id,
            shop: shop.clone(),
            bonus: before.bonus,
        };
        assert_eq!(events, [event.to_xdr(env, &self.plan)]);
        assert_eq!(
            auths,
            [(
                shop.clone(),
                self.signed("release_bonus", (family.clone(), id), None)
            )]
        );
        assert_eq!(
            self.plan().get_plan(family, &id),
            Plan {
                bonus: 0,
                ..before.clone()
            }
        );
        assert_eq!(
            self.plan().get_shop(&shop),
            Shop {
                free: shop_before.free + before.bonus,
                reserved: shop_before.reserved - before.bonus,
                ..shop_before
            }
        );
        assert_eq!(self.plan().totals(), totals_before);
        assert_eq!(self.gold_at_home(&shop), shop_home);
        assert_eq!(self.gold_at_home(family), family_home);
        released
    }
}
