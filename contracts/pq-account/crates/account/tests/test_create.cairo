//! Fresh deployment in both modes and both schemes, and the signature format: every
//! malformed, mismatched or tampered signature is rejected.

use bramble_pq_account::interface::{
    IPqAccountDispatcherTrait, IPqDeployableDispatcher, IPqDeployableDispatcherTrait,
    MODE_HYBRID, MODE_PQ_ONLY, SCHEME_FALCON_512, SCHEME_NONE, SCHEME_SLH_DSA_BLAKE2S_128S,
    SIGNATURE_FORMAT_VERSION,
};
use openzeppelin_interfaces::accounts::{IPublicKeyDispatcher, IPublicKeyDispatcherTrait};
use openzeppelin_interfaces::accounts::ISRC6DispatcherTrait;
use crate::fixtures;
use crate::utils::{
    accepts, ctor_calldata, deploy_fresh, deploy_hybrid_slh, hybrid_falcon_tx_signature,
    hybrid_signature, hybrid_slh_tx_signature, pq, pq_class, pq_only_signature, set_tx, src6,
    stark_key, stark_key_2, stark_sign, try_deploy_fresh, with_change,
};

#[test]
fn test_hybrid_slh_accepts_both_signatures() {
    let account = deploy_hybrid_slh();
    assert_eq!(pq(account).get_pq_scheme(), SCHEME_SLH_DSA_BLAKE2S_128S);
    assert_eq!(pq(account).get_pq_mode(), MODE_HYBRID);
    assert_eq!(pq(account).get_pq_public_key(), fixtures::slh_a_public_key());
    assert_eq!(IPublicKeyDispatcher { contract_address: account }.get_public_key(), stark_key().public_key);
    assert!(accepts(account, hybrid_slh_tx_signature()));
    set_tx(fixtures::TX_HASH, hybrid_slh_tx_signature().span());
    assert_eq!(src6(account).__validate__(array![]), starknet::VALIDATED);
}

#[test]
fn test_pq_only_slh() {
    let account = deploy_fresh(0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key());
    assert_eq!(IPublicKeyDispatcher { contract_address: account }.get_public_key(), 0);
    assert!(accepts(account, pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_tx())));
    // The hybrid layout is not a PQ-only signature.
    assert!(!accepts(account, hybrid_slh_tx_signature()));
}

#[test]
fn test_hybrid_falcon() {
    let account = deploy_fresh(
        stark_key().public_key, SCHEME_FALCON_512, MODE_HYBRID, fixtures::falcon_public_key(),
    );
    assert!(accepts(account, hybrid_falcon_tx_signature()));
    assert!(!accepts(account, hybrid_slh_tx_signature()));
}

#[test]
fn test_pq_only_falcon() {
    let account = deploy_fresh(0, SCHEME_FALCON_512, MODE_PQ_ONLY, fixtures::falcon_public_key());
    assert!(accepts(account, pq_only_signature(SCHEME_FALCON_512, fixtures::falcon_tx())));
    assert!(!accepts(account, pq_only_signature(SCHEME_FALCON_512, with_change(fixtures::falcon_tx(), 0, 1))));
    assert!(!accepts(account, pq_only_signature(SCHEME_FALCON_512, with_change(fixtures::falcon_tx(), 29, 1))));
    assert!(!accepts(account, pq_only_signature(SCHEME_FALCON_512, with_change(fixtures::falcon_tx(), 59, 1))));
}

#[test]
fn test_validate_deploy() {
    let account = deploy_hybrid_slh();
    set_tx(fixtures::TX_HASH, hybrid_slh_tx_signature().span());
    let result = IPqDeployableDispatcher { contract_address: account }
        .__validate_deploy__(
            pq_class().into(), 0, stark_key().public_key, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID,
            fixtures::slh_a_public_key(),
        );
    assert_eq!(result, starknet::VALIDATED);
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_validate_deploy_rejects_missing_pq_signature() {
    let account = deploy_hybrid_slh();
    let (r, s) = stark_sign(stark_key(), fixtures::TX_HASH);
    set_tx(fixtures::TX_HASH, array![r, s].span());
    IPqDeployableDispatcher { contract_address: account }
        .__validate_deploy__(
            pq_class().into(), 0, stark_key().public_key, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID,
            fixtures::slh_a_public_key(),
        );
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_validate_rejects_tampered_signature() {
    let account = deploy_hybrid_slh();
    set_tx(fixtures::TX_HASH, with_change(hybrid_slh_tx_signature(), 100, 1).span());
    src6(account).__validate__(array![]);
}

#[test]
fn test_rejects_malformed_signatures() {
    let account = deploy_hybrid_slh();
    let good = hybrid_slh_tx_signature();
    // Tampering in the R, FORS and hypertree parts, and in the Stark half.
    assert!(!accepts(account, with_change(good.clone(), 4, 1)));
    assert!(!accepts(account, with_change(good.clone(), 4 + 200, 1)));
    assert!(!accepts(account, with_change(good.clone(), 4 + 490, 1)));
    assert!(!accepts(account, with_change(good.clone(), 2, 1)));
    assert!(!accepts(account, with_change(good.clone(), 3, 1)));
    // Wrong format version or scheme id.
    assert!(!accepts(account, with_change(good.clone(), 0, 1)));
    assert!(!accepts(account, with_change(good.clone(), 1, 1)));
    assert!(!accepts(account, with_change(good.clone(), 1, -1)));
    // A Falcon-framed signature on an SLH-DSA account.
    assert!(!accepts(account, hybrid_falcon_tx_signature()));
    // Key B, or another Stark key.
    assert!(!accepts(account, hybrid_signature(SCHEME_SLH_DSA_BLAKE2S_128S, stark_key(), fixtures::TX_HASH, fixtures::slh_b_tx())));
    assert!(!accepts(account, hybrid_signature(SCHEME_SLH_DSA_BLAKE2S_128S, stark_key_2(), fixtures::TX_HASH, fixtures::slh_a_tx())));
    // Only one half, or neither.
    let (r, s) = stark_sign(stark_key(), fixtures::TX_HASH);
    assert!(!accepts(account, array![r, s]));
    assert!(!accepts(account, array![SIGNATURE_FORMAT_VERSION, SCHEME_SLH_DSA_BLAKE2S_128S.into(), r, s]));
    assert!(!accepts(account, pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_tx())));
    assert!(!accepts(account, array![]));
    assert!(!accepts(account, array![SIGNATURE_FORMAT_VERSION]));
    // Truncated or extended.
    let mut long = good.clone();
    long.append(0);
    assert!(!accepts(account, long));
    let short: Array<felt252> = good.span().slice(0, good.len() - 1).into();
    assert!(!accepts(account, short));
    // Another hash.
    assert_eq!(src6(account).is_valid_signature(fixtures::TX_HASH + 1, good), 0);
}

#[test]
fn test_constructor_rejects_bad_configuration() {
    let stark = stark_key().public_key;
    let slh = fixtures::slh_a_public_key();
    assert!(try_deploy_fresh(stark, SCHEME_NONE, MODE_HYBRID, slh.clone()).is_err());
    assert!(try_deploy_fresh(stark, 3, MODE_HYBRID, slh.clone()).is_err());
    assert!(try_deploy_fresh(stark, SCHEME_SLH_DSA_BLAKE2S_128S, 0, slh.clone()).is_err());
    assert!(try_deploy_fresh(stark, SCHEME_SLH_DSA_BLAKE2S_128S, 3, slh.clone()).is_err());
    // Hybrid needs a Stark key; PQ-only must not have one.
    assert!(try_deploy_fresh(0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, slh.clone()).is_err());
    assert!(try_deploy_fresh(stark, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, slh.clone()).is_err());
    // Key shape: SLH-DSA is two felts below 2^128; Falcon is 29 felts.
    assert!(try_deploy_fresh(stark, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, array![1]).is_err());
    assert!(try_deploy_fresh(stark, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, array![1, 0x100000000000000000000000000000000]).is_err());
    assert!(try_deploy_fresh(stark, SCHEME_FALCON_512, MODE_HYBRID, slh).is_err());
}

#[test]
fn test_ctor_calldata_shape() {
    // Guards the calldata layout the wallet and the Sepolia scripts build.
    let calldata = ctor_calldata(7, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, array![8, 9]);
    assert_eq!(calldata, array![7, 1, 1, 2, 8, 9]);
}
