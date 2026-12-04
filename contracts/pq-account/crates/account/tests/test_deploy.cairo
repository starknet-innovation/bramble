//! `__validate_deploy__` for every scheme and mode: the deploy signature must match the
//! scheme and mode the constructor stored, and both halves of a hybrid signature count.

use bramble_pq_account::interface::{
    IPqDeployableDispatcher, IPqDeployableDispatcherTrait, MODE_HYBRID, MODE_PQ_ONLY,
    SCHEME_FALCON_512, SCHEME_SLH_DSA_BLAKE2S_128S,
};
use crate::fixtures;
use crate::utils::{
    deploy_fresh, deploy_hybrid_slh, hybrid_falcon_tx_signature, hybrid_slh_tx_signature,
    pq_class, pq_only_signature, set_tx, stark_key, with_change,
};

/// Deploys the account, then runs `__validate_deploy__` under `signature` over `TX_HASH`.
fn validate_deploy(
    stark_public_key: felt252,
    scheme: u8,
    mode: u8,
    pq_public_key: Array<felt252>,
    signature: Array<felt252>,
) -> felt252 {
    let account = deploy_fresh(stark_public_key, scheme, mode, pq_public_key.clone());
    set_tx(fixtures::TX_HASH, signature.span());
    IPqDeployableDispatcher { contract_address: account }
        .__validate_deploy__(pq_class().into(), 0, stark_public_key, scheme, mode, pq_public_key)
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_hybrid_deploy_rejects_tampered_pq_half() {
    let account = deploy_hybrid_slh();
    // Index 100 is inside the SLH-DSA signature; the Stark half at 2 and 3 stays valid.
    set_tx(fixtures::TX_HASH, with_change(hybrid_slh_tx_signature(), 100, 1).span());
    IPqDeployableDispatcher { contract_address: account }
        .__validate_deploy__(
            pq_class().into(), 0, stark_key().public_key, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID,
            fixtures::slh_a_public_key(),
        );
}

#[test]
fn test_pq_only_slh_deploy() {
    let signature = pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_tx());
    let result = validate_deploy(
        0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key(), signature,
    );
    assert_eq!(result, starknet::VALIDATED);
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_pq_only_slh_deploy_rejects_falcon_signature() {
    let signature = pq_only_signature(SCHEME_FALCON_512, fixtures::falcon_tx());
    validate_deploy(
        0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key(), signature,
    );
}

#[test]
fn test_hybrid_falcon_deploy() {
    let result = validate_deploy(
        stark_key().public_key, SCHEME_FALCON_512, MODE_HYBRID, fixtures::falcon_public_key(),
        hybrid_falcon_tx_signature(),
    );
    assert_eq!(result, starknet::VALIDATED);
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_hybrid_falcon_deploy_rejects_slh_signature() {
    validate_deploy(
        stark_key().public_key, SCHEME_FALCON_512, MODE_HYBRID, fixtures::falcon_public_key(),
        hybrid_slh_tx_signature(),
    );
}

#[test]
fn test_pq_only_falcon_deploy() {
    let signature = pq_only_signature(SCHEME_FALCON_512, fixtures::falcon_tx());
    let result = validate_deploy(
        0, SCHEME_FALCON_512, MODE_PQ_ONLY, fixtures::falcon_public_key(), signature,
    );
    assert_eq!(result, starknet::VALIDATED);
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_pq_only_falcon_deploy_rejects_slh_signature() {
    let signature = pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_tx());
    validate_deploy(0, SCHEME_FALCON_512, MODE_PQ_ONLY, fixtures::falcon_public_key(), signature);
}
