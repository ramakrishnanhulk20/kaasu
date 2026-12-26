//! Shared fixtures for the acceptance tests: a fake Reflector oracle whose
//! answer the test sets, fake gold desks that misbehave on purpose, and a
//! world builder that wires the real contracts to two real Stellar Asset
//! Contracts the way the deploy script will.
//!
//! The tests themselves live in `tests/`. Nothing here asserts a contract
//! rule except `World::assert_books`, which several files share.

use std::{collections::BTreeMap, rc::Rc};

use soroban_sdk::{
    testutils::{
        Address as _, EnvTestConfig, Ledger, MockAuth, MockAuthInvoke, StellarAssetContract,
    },
    token::{StellarAssetClient, TokenClient},
    xdr, Address, Bytes, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
};

use faucet::FaucetClient;
use gold_desk::GoldDeskClient;
use plan::{Plan, PlanContractClient, Shop, Terms, Totals};

pub use fake_desk::{FakeDesk, FakeDeskClient, Misbehaviour, REPORTED_GRAMS};
pub use layout::{FaucetKey, PlanKey};
pub use reflector::{FakeOracle, FakeOracleClient};

/// One dollar in the 7-decimal units both test tokens use. A gram of gold
/// is the same number of units.
pub const ONE_DOLLAR: i128 = 10_000_000;

/// The live Reflector testnet gold price read on 26 December 2026:
/// 3,570.66 dollars per troy ounce, 14 decimals.
pub const LIVE_PRICE: i128 = 357_066_296_420_971_513;

/// The Reflector round that price came from, 06:40:00 UTC that day.
pub const LIVE_ROUND: u64 = 1_798_267_200;

/// Reflector publishes a round every 300 seconds.
pub const ROUND_SECS: u64 = 300;

/// Every world starts with the price 127 seconds old, as it was when read.
pub const START_TIME: u64 = LIVE_ROUND + 127;

/// Any sequence number works. Ledgers then advance one per 5 seconds so that
/// record lifetimes run at the network's pace.
pub const START_SEQUENCE: u32 = 1_000_000;
pub const LEDGER_SECS: u64 = 5;

pub const TESTNET_PASSPHRASE: &str = "Test SDF Network ; September 2015";

/// Testnet's base reserve of 0.5 XLM, and its record lifetimes read on 26
/// December 2026. The test host defaults the base reserve to 0, which would
/// hide every reserve failure.
pub const BASE_RESERVE: u32 = 5_000_000;
pub const MIN_TEMP_TTL: u32 = 720;
pub const MIN_PERSISTENT_TTL: u32 = 120_960;
pub const MAX_ENTRY_TTL: u32 = 3_110_400;

/// What Friendbot gives a new testnet account: 10,000 XLM in stroops.
pub const FRIENDBOT_STROOPS: i64 = 100_000_000_000;

/// About one day of ledgers. A record's life is renewed only once this many
/// ledgers have passed since it was last at the maximum.
pub const RENEW_AFTER_LEDGERS: u32 = 17_280;

/// The storage keys the interface sheet fixes, copied here so the tests can
/// name a contract's records without reaching into its code. A contract
/// that stores under any other key fails the record tests.
pub mod layout {
    use soroban_sdk::{contracttype, Address};

    #[contracttype]
    #[derive(Clone, Debug, Eq, PartialEq)]
    pub enum PlanKey {
        Config,
        Counters,
        Plan(Address, u32),
        Shop(Address),
        PlanCount(Address),
    }

    #[contracttype]
    #[derive(Clone, Debug, Eq, PartialEq)]
    pub enum FaucetKey {
        Config,
        Claimed(Address),
    }
}

/// A contract's persistent records, each with its value and the last ledger
/// it lives to, keyed by the record's key. The instance is one of them,
/// under `xdr::ScVal::LedgerKeyContractInstance`.
pub type Records = BTreeMap<xdr::ScVal, (xdr::ScVal, u32)>;

/// A stand-in for the Reflector oracle. It answers the two calls the desk
/// makes in Reflector's exact shape; its other functions let a test choose
/// the answer.
pub mod reflector {
    use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, Address, Env, Symbol};

    /// Reflector's asset type, copied separately from the desk's copy so a
    /// desk that declares a different shape fails here.
    #[contracttype]
    #[derive(Clone, Debug, Eq, PartialEq)]
    pub enum Asset {
        Stellar(Address),
        Other(Symbol),
    }

    #[contracttype]
    #[derive(Clone, Debug, Eq, PartialEq)]
    pub struct PriceData {
        pub price: i128,
        pub timestamp: u64,
    }

    #[contracttype]
    #[derive(Clone)]
    enum FeedKey {
        Decimals,
        Gold,
    }

    #[contract]
    pub struct FakeOracle;

    #[contractimpl]
    impl FakeOracle {
        pub fn __constructor(env: Env, decimals: u32) {
            env.storage().instance().set(&FeedKey::Decimals, &decimals);
        }

        pub fn set_price(env: Env, price: i128, timestamp: u64) {
            env.storage()
                .instance()
                .set(&FeedKey::Gold, &PriceData { price, timestamp });
        }

        pub fn clear_price(env: Env) {
            env.storage().instance().remove(&FeedKey::Gold);
        }

        /// Keeps the price and moves its time, like a feed that repeats the
        /// last price on a closed market.
        pub fn restamp(env: Env, timestamp: u64) {
            let stored: Option<PriceData> = env.storage().instance().get(&FeedKey::Gold);
            if let Some(mut data) = stored {
                data.timestamp = timestamp;
                env.storage().instance().set(&FeedKey::Gold, &data);
            }
        }

        pub fn set_decimals(env: Env, decimals: u32) {
            env.storage().instance().set(&FeedKey::Decimals, &decimals);
        }

        /// Answers only for gold, as Reflector answers `None` for an asset it
        /// does not list. A desk that asks for anything else sees no price.
        pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
            if asset != Asset::Other(symbol_short!("XAU")) {
                return None;
            }
            env.storage().instance().get(&FeedKey::Gold)
        }

        pub fn decimals(env: Env) -> u32 {
            env.storage()
                .instance()
                .get(&FeedKey::Decimals)
                .unwrap_or_default()
        }
    }
}

/// Gold desks that lie to the plan contract. Each takes the family's dollars
/// like the real desk, then breaks one promise.
pub mod fake_desk {
    use soroban_sdk::{
        contract, contractimpl, contracttype, symbol_short,
        token::{StellarAssetClient, TokenClient},
        Address, Env,
    };

    /// The grams every fake desk reports, except `IgnoresMinimum` and
    /// `SellsNothing`.
    pub const REPORTED_GRAMS: i128 = 5_000_000;

    #[contracttype]
    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    pub enum Misbehaviour {
        /// Creates one unit less than it reports.
        MintsLess,
        /// Creates one unit more than it reports.
        MintsMore,
        /// Reports grams but creates none.
        MintsNothing,
        /// Creates what it reports, then sends one more unit in a separate
        /// transfer during the same call.
        ExtraTransfer,
        /// Creates and reports one unit less than the buyer's minimum.
        IgnoresMinimum,
        /// Creates nothing and reports nothing.
        SellsNothing,
    }

    #[contracttype]
    #[derive(Clone)]
    struct Setup {
        usd: Address,
        gold: Address,
        behaviour: Misbehaviour,
    }

    #[contract]
    pub struct FakeDesk;

    #[contractimpl]
    impl FakeDesk {
        pub fn __constructor(env: Env, usd: Address, gold: Address, behaviour: Misbehaviour) {
            env.storage().instance().set(
                &symbol_short!("setup"),
                &Setup {
                    usd,
                    gold,
                    behaviour,
                },
            );
        }

        pub fn buy(env: Env, payer: Address, usd: i128, min_grams: i128, to: Address) -> i128 {
            payer.require_auth();
            let setup: Setup = env
                .storage()
                .instance()
                .get(&symbol_short!("setup"))
                .unwrap();
            let desk = env.current_contract_address();
            TokenClient::new(&env, &setup.usd).transfer(&payer, &desk, &usd);

            let (minted, reported) = match setup.behaviour {
                Misbehaviour::MintsLess => (REPORTED_GRAMS - 1, REPORTED_GRAMS),
                Misbehaviour::MintsMore => (REPORTED_GRAMS + 1, REPORTED_GRAMS),
                Misbehaviour::MintsNothing => (0, REPORTED_GRAMS),
                Misbehaviour::ExtraTransfer => (REPORTED_GRAMS, REPORTED_GRAMS),
                Misbehaviour::IgnoresMinimum => (min_grams - 1, min_grams - 1),
                Misbehaviour::SellsNothing => (0, 0),
            };
            let gold = StellarAssetClient::new(&env, &setup.gold);
            if minted > 0 {
                gold.mint(&to, &minted);
            }
            if setup.behaviour == Misbehaviour::ExtraTransfer {
                gold.mint(&desk, &1);
                TokenClient::new(&env, &setup.gold).transfer(&desk, &to, &1);
            }
            reported
        }
    }
}

/// The error the network raises when a required signature is missing, or
/// signs a different call.
pub fn missing_signature() -> soroban_sdk::Error {
    soroban_sdk::Error::from_type_and_code(xdr::ScErrorType::Auth, xdr::ScErrorCode::InvalidAction)
}

/// A contract's own refusal with this number, as any caller sees it.
pub fn refusal(code: u32) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(code)
}

/// Calls `function` with exactly the signatures in `signed` (none when
/// empty) and returns the network's own error on refusal, so a missing
/// signature can be told apart from a crash.
pub fn call_signed<T: TryFromVal<Env, Val>>(
    env: &Env,
    contract: &Address,
    function: &str,
    args: Vec<Val>,
    signed: &[MockAuth],
) -> Result<T, soroban_sdk::Error> {
    if signed.is_empty() {
        env.set_auths(&[]);
    } else {
        env.mock_auths(signed);
    }
    let outcome = env.try_invoke_contract::<T, soroban_sdk::Error>(
        contract,
        &Symbol::new(env, function),
        args,
    );
    env.set_auths(&[]);
    match outcome {
        Ok(Ok(value)) => Ok(value),
        Err(Ok(error)) if error.is_type(xdr::ScErrorType::Contract) => Err(error),
        Err(Ok(_)) => Err(error_behind_try_call(env)),
        Ok(Err(_)) => panic!("{function} returned a value of another type"),
        Err(Err(_)) => unreachable!("a raw error always converts to itself"),
    }
}

/// The host's `try_call` reports every error that is not a contract's own as
/// `Error(Context, InvalidAction)`, whether a signature was missing or the
/// contract crashed. The real error stays in the diagnostic log, newest last.
fn error_behind_try_call(env: &Env) -> soroban_sdk::Error {
    let log = env.host().get_diagnostic_events().unwrap();
    for event in log.0.iter().rev() {
        let xdr::ContractEventBody::V0(body) = &event.event.body;
        let [xdr::ScVal::Symbol(topic), xdr::ScVal::Error(error)] = body.topics.as_slice() else {
            continue;
        };
        let xdr::ScVal::Vec(Some(data)) = &body.data else {
            continue;
        };
        let from_try_call = matches!(
            data.first(),
            Some(xdr::ScVal::String(text)) if text.as_slice() == b"contract try_call failed"
        );
        if topic.as_slice() == b"error" && from_try_call {
            return error.clone().into();
        }
    }
    panic!("the diagnostic log has no failed try_call")
}

/// Terms within every limit, with the given figures.
pub fn terms(monthly_usd: i128, months: u32, period_secs: u64, bonus_grams: i128) -> Terms {
    Terms {
        monthly_usd,
        months,
        period_secs,
        bonus_grams,
    }
}

/// 100 dollars a month for 3 one-minute months, no bonus.
pub fn standard_terms() -> Terms {
    terms(100 * ONE_DOLLAR, 3, 60, 0)
}

/// Everything a refused payment must leave exactly as it was.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanState {
    pub plan: Plan,
    pub shop: Shop,
    pub totals: Totals,
    pub family_usd: i128,
    pub desk_usd: i128,
    pub plan_gold: i128,
}

/// The real contracts, two real Stellar Asset Contracts and a fake oracle,
/// on a ledger that starts at the live price's time.
pub struct World {
    pub env: Env,
    /// Stands in for the deploy key: issues both assets, then hands each
    /// token's admin role to the contract that may create it.
    pub deployer: Address,
    pub usd: Address,
    pub gold: Address,
    usd_asset: xdr::Asset,
    pub oracle: Address,
    pub faucet: Address,
    /// The desk the plan contract buys from: the real one, or a fake.
    pub desk: Address,
    pub plan: Address,
}

impl Default for World {
    fn default() -> Self {
        Self::new()
    }
}

impl World {
    /// The deployed shape: the real faucet, desk and plan.
    pub fn new() -> Self {
        Self::build(None)
    }

    /// The deployed shape, except that the plan buys from a fake desk that
    /// misbehaves in the given way and holds the gold admin role.
    pub fn with_fake_desk(behaviour: Misbehaviour) -> Self {
        Self::build(Some(behaviour))
    }

    fn build(fake: Option<Misbehaviour>) -> Self {
        // Snapshots written on drop would litter the crate with JSON files.
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        let network_id = env
            .crypto()
            .sha256(&Bytes::from_slice(&env, TESTNET_PASSPHRASE.as_bytes()))
            .to_array();
        env.ledger().with_mut(|ledger| {
            ledger.sequence_number = START_SEQUENCE;
            ledger.timestamp = START_TIME;
            ledger.network_id = network_id;
            ledger.base_reserve = BASE_RESERVE;
            ledger.min_temp_entry_ttl = MIN_TEMP_TTL;
            ledger.min_persistent_entry_ttl = MIN_PERSISTENT_TTL;
            ledger.max_entry_ttl = MAX_ENTRY_TTL;
        });

        let deployer = Address::generate(&env);
        let usd_sac: StellarAssetContract =
            env.register_stellar_asset_contract_v2(deployer.clone());
        let gold_sac = env.register_stellar_asset_contract_v2(deployer.clone());
        let usd = usd_sac.address();
        let gold = gold_sac.address();

        let oracle = env.register(FakeOracle, (gold_desk::PRICE_DECIMALS,));
        FakeOracleClient::new(&env, &oracle).set_price(&LIVE_PRICE, &LIVE_ROUND);

        let faucet = env.register(faucet::Faucet, (usd.clone(),));
        let desk = match fake {
            None => env.register(
                gold_desk::GoldDesk,
                (usd.clone(), gold.clone(), oracle.clone()),
            ),
            Some(behaviour) => env.register(FakeDesk, (usd.clone(), gold.clone(), behaviour)),
        };
        let plan = env.register(plan::PlanContract, (gold.clone(), desk.clone()));

        hand_over_admin(&env, &deployer, &usd, &faucet);
        hand_over_admin(&env, &deployer, &gold, &desk);

        World {
            env,
            deployer,
            usd,
            gold,
            usd_asset: usd_sac.asset(),
            oracle,
            faucet,
            desk,
            plan,
        }
    }

    pub fn faucet(&self) -> FaucetClient<'_> {
        FaucetClient::new(&self.env, &self.faucet)
    }

    /// The real desk's client. Only meaningful in a world built by `new`.
    pub fn desk(&self) -> GoldDeskClient<'_> {
        GoldDeskClient::new(&self.env, &self.desk)
    }

    pub fn plan(&self) -> PlanContractClient<'_> {
        PlanContractClient::new(&self.env, &self.plan)
    }

    pub fn oracle(&self) -> FakeOracleClient<'_> {
        FakeOracleClient::new(&self.env, &self.oracle)
    }

    pub fn usd_of(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.usd).balance(who)
    }

    pub fn gold_of(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.gold).balance(who)
    }

    pub fn now(&self) -> u64 {
        self.env.ledger().timestamp()
    }

    /// Moves the ledger clock only. The oracle's price keeps its old time.
    pub fn set_clock(&self, timestamp: u64) {
        assert!(timestamp >= START_TIME, "the clock never runs backwards");
        let ledgers = u32::try_from((timestamp - START_TIME) / LEDGER_SECS).unwrap();
        self.env.ledger().with_mut(|ledger| {
            ledger.timestamp = timestamp;
            ledger.sequence_number = START_SEQUENCE + ledgers;
        });
    }

    /// Moves the ledger clock and keeps the feed live, as on the network: the
    /// last price is restamped with the latest 300-second round.
    pub fn move_to(&self, timestamp: u64) {
        self.set_clock(timestamp);
        self.oracle().restamp(&(timestamp - timestamp % ROUND_SECS));
    }

    /// Moves exactly `ledgers` ledgers on, 5 seconds each, and keeps the feed
    /// live.
    pub fn advance_ledgers(&self, ledgers: u32) {
        let sequence = self.env.ledger().sequence();
        self.move_to(self.now() + LEDGER_SECS * u64::from(ledgers));
        assert_eq!(self.env.ledger().sequence(), sequence + ledgers);
    }

    /// A fresh address with no history. It is a contract address, so it
    /// never needs a token line.
    pub fn someone(&self) -> Address {
        Address::generate(&self.env)
    }

    /// A contract address made from one fixed byte: the same party in every
    /// world, so two worlds can be compared record by record.
    pub fn party(&self, byte: u8) -> Address {
        let id = xdr::ScAddress::Contract(xdr::ContractId(xdr::Hash([byte; 32])));
        Address::try_from_val(&self.env, &id).unwrap()
    }

    /// The longest life a record can have from this ledger, in ledgers.
    pub fn max_life(&self) -> u32 {
        self.env.storage().max_ttl()
    }

    /// The ledgers a record ending at `live_until` has left, not counting
    /// this one.
    pub fn life_left(&self, live_until: u32) -> u32 {
        live_until - self.env.ledger().sequence()
    }

    /// A storage key as the ledger stores it.
    pub fn key<K: IntoVal<Env, Val>>(&self, key: &K) -> xdr::ScVal {
        xdr::ScVal::try_from_val(&self.env, &key.into_val(&self.env)).unwrap()
    }

    /// Every persistent record `contract` holds, read from the ledger itself.
    pub fn records(&self, contract: &Address) -> Records {
        let owner: xdr::ScAddress = contract.into();
        let mut found = Records::new();
        for (key, entry) in self.env.host().get_stored_entries().unwrap() {
            let xdr::LedgerKey::ContractData(data_key) = key.as_ref() else {
                continue;
            };
            if data_key.contract != owner
                || data_key.durability != xdr::ContractDataDurability::Persistent
            {
                continue;
            }
            let Some((entry, Some(live_until))) = entry else {
                continue;
            };
            let xdr::LedgerEntryData::ContractData(data) = &entry.data else {
                continue;
            };
            found.insert(data_key.key.clone(), (data.val.clone(), live_until));
        }
        found
    }

    /// Gives `who` the faucet's 1,000 dollars, signed by `who` alone.
    pub fn claim_dollars(&self, who: &Address) {
        self.faucet()
            .mock_auths(&[MockAuth {
                address: who,
                invoke: &MockAuthInvoke {
                    contract: &self.faucet,
                    fn_name: "claim",
                    args: (who.clone(),).into_val(&self.env),
                    sub_invokes: &[],
                },
            }])
            .claim(who);
    }

    /// A real Stellar account (a G address) as Friendbot leaves it: 10,000
    /// XLM, one master key, no token lines.
    pub fn new_account(&self) -> Address {
        let fresh: xdr::ScAddress = (&Address::generate(&self.env)).into();
        let xdr::ScAddress::Contract(xdr::ContractId(xdr::Hash(key))) = fresh else {
            unreachable!("Address::generate makes contract addresses")
        };
        let account_id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(key)));
        let entry = xdr::LedgerEntry {
            last_modified_ledger_seq: START_SEQUENCE,
            data: xdr::LedgerEntryData::Account(xdr::AccountEntry {
                account_id: account_id.clone(),
                balance: FRIENDBOT_STROOPS,
                seq_num: xdr::SequenceNumber(i64::from(START_SEQUENCE) << 32),
                num_sub_entries: 0,
                inflation_dest: None,
                flags: 0,
                home_domain: xdr::String32::default(),
                thresholds: xdr::Thresholds([1, 0, 0, 0]),
                signers: xdr::VecM::default(),
                ext: xdr::AccountEntryExt::V0,
            }),
            ext: xdr::LedgerEntryExt::V0,
        };
        let key = xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
            account_id: account_id.clone(),
        });
        self.env
            .host()
            .add_ledger_entry(&Rc::new(key), &Rc::new(entry), None)
            .unwrap();
        Address::try_from_val(&self.env, &xdr::ScAddress::Account(account_id)).unwrap()
    }

    /// The balance on an account's test dollar line, read from the ledger
    /// entry itself, or `None` when the account has no such line.
    pub fn dollar_line(&self, account: &Address) -> Option<i64> {
        let xdr::ScAddress::Account(account_id) = account.into() else {
            panic!("only a G address has token lines")
        };
        let xdr::Asset::CreditAlphanum4(code) = self.usd_asset.clone() else {
            unreachable!("the test host issues 4-letter assets")
        };
        let key = xdr::LedgerKey::Trustline(xdr::LedgerKeyTrustLine {
            account_id,
            asset: xdr::TrustLineAsset::CreditAlphanum4(code),
        });
        let found = self.env.host().get_ledger_entry(&Rc::new(key)).unwrap();
        found.map(|(entry, _)| match &entry.data {
            xdr::LedgerEntryData::Trustline(line) => line.balance,
            other => panic!("expected a trustline, found {other:?}"),
        })
    }

    /// Opens a plan with both sides' signatures allowed. For tests that are
    /// not about who signs. Returns the family's own plan number.
    pub fn open_plan(&self, family: &Address, shop: &Address, terms: &Terms) -> u32 {
        self.plan().mock_all_auths().join(family, shop, terms)
    }

    /// Everything a payment on the family's plan `id` could change.
    pub fn plan_state(&self, family: &Address, id: u32) -> PlanState {
        let plan = self.plan().get_plan(family, &id);
        PlanState {
            shop: self.plan().get_shop(&plan.shop),
            totals: self.plan().totals(),
            family_usd: self.usd_of(family),
            desk_usd: self.usd_of(&self.desk),
            plan_gold: self.gold_of(&self.plan),
            plan,
        }
    }

    /// C2: each total equals the sum of its parts, and the contract's real
    /// gold covers everything it owes families plus every shop pool.
    /// `plans` (family and number) and `shops` must list every plan and shop
    /// the test created.
    pub fn assert_books(&self, plans: &[(Address, u32)], shops: &[Address]) {
        let contract = self.plan();
        let totals = contract.totals();
        let held = self.gold_of(&self.plan);
        assert_eq!(totals.held, held, "held must be the real gold balance");

        let saved: i128 = plans
            .iter()
            .map(|(family, id)| contract.get_plan(family, id).grams)
            .sum();
        let owed_by_shops: i128 = shops.iter().map(|s| contract.get_shop(s).owed).sum();
        let pooled: i128 = shops
            .iter()
            .map(|s| {
                let shop = contract.get_shop(s);
                shop.free + shop.reserved
            })
            .sum();
        assert_eq!(totals.owed, saved, "total owed must equal the plans' grams");
        assert_eq!(
            totals.owed, owed_by_shops,
            "total owed must equal the shops' owed"
        );
        assert_eq!(
            totals.pooled, pooled,
            "total pooled must equal the shops' pools"
        );
        assert!(
            totals.held >= totals.owed + totals.pooled,
            "the contract holds {} but owes {} and pools {}",
            totals.held,
            totals.owed,
            totals.pooled
        );
    }
}

fn hand_over_admin(env: &Env, deployer: &Address, token: &Address, new_admin: &Address) {
    StellarAssetClient::new(env, token)
        .mock_auths(&[MockAuth {
            address: deployer,
            invoke: &MockAuthInvoke {
                contract: token,
                fn_name: "set_admin",
                args: (new_admin.clone(),).into_val(env),
                sub_invokes: &[],
            },
        }])
        .set_admin(new_admin);
}
