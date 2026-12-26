//! One number, one meaning. A refusal inside a nested call reaches the
//! caller as a bare number, so a number shared by two contracts would name
//! the wrong reason, and these contracts can never be changed. Stellar's own
//! token contract is one of the callees: it uses 1 to 15.
//!
//! Not covered here: which refusal each function gives. The other files do
//! that.

use soroban_sdk::Error as Raw;

/// Kept clear of our own numbers, with room for the token contract to grow.
const TOKEN_CONTRACT_NUMBERS: core::ops::RangeInclusive<u32> = 0..=100;

// C12
#[test]
fn no_two_contracts_share_an_error_number() {
    let mut named = [0; 3];
    for code in 0..=1_000 {
        let raw = Raw::from_contract_error(code);
        let owners = [
            plan::Error::try_from(raw).is_ok(),
            gold_desk::Error::try_from(raw).is_ok(),
            faucet::Error::try_from(raw).is_ok(),
        ];
        let count = owners.iter().filter(|owner| **owner).count();
        assert!(
            count <= 1,
            "error {code} means something in {count} contracts"
        );
        assert!(
            count == 0 || !TOKEN_CONTRACT_NUMBERS.contains(&code),
            "error {code} is already used by the token contract"
        );
        for (total, owner) in named.iter_mut().zip(owners) {
            *total += usize::from(owner);
        }
    }
    assert!(named.iter().all(|total| *total > 0), "found {named:?}");
}
