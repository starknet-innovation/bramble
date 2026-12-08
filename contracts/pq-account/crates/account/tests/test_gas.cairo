//! Validation cost against the 100M L2-gas `__validate__` cap, for each scheme and mode,
//! with SLH-DSA at the costliest of 300 sampled signatures.

use bramble_pq_account::interface::{
    MODE_HYBRID, MODE_PQ_ONLY, SCHEME_FALCON_512, SCHEME_SLH_DSA_BLAKE2S_128S,
};
use core::testing::get_available_gas;
use openzeppelin_interfaces::accounts::ISRC6DispatcherTrait;
use starknet::ContractAddress;
use crate::fixtures;
use crate::utils::{
    deploy_fresh, deploy_hybrid_slh, hybrid_falcon_tx_signature, hybrid_signature,
    pq_only_signature, set_tx, src6, stark_key,
};

const VALIDATE_MAX_L2_GAS: u128 = 100_000_000;

/// L2 gas used by one `__validate__` call under `signature` over `hash`.
fn validate_gas(account: ContractAddress, hash: felt252, signature: Array<felt252>) -> u128 {
    set_tx(hash, signature.span());
    let before = get_available_gas();
    assert_eq!(src6(account).__validate__(array![]), starknet::VALIDATED);
    let used = before - get_available_gas();
    assert!(used < VALIDATE_MAX_L2_GAS, "validate used {} L2 gas", used);
    used
}

#[test]
fn test_gas_hybrid_slh_worst_case() {
    let account = deploy_hybrid_slh();
    let signature = hybrid_signature(
        SCHEME_SLH_DSA_BLAKE2S_128S, stark_key(), fixtures::WORST_TX_HASH, fixtures::slh_a_worst(),
    );
    println!("hybrid SLH-DSA (worst sampled): {}", validate_gas(account, fixtures::WORST_TX_HASH, signature));
}

#[test]
fn test_gas_pq_only_slh_worst_case() {
    let account = deploy_fresh(0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key());
    let signature = pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_worst());
    println!("PQ-only SLH-DSA (worst sampled): {}", validate_gas(account, fixtures::WORST_TX_HASH, signature));
}

#[test]
fn test_gas_hybrid_falcon() {
    let account = deploy_fresh(
        stark_key().public_key, SCHEME_FALCON_512, MODE_HYBRID, fixtures::falcon_public_key(),
    );
    println!("hybrid Falcon-512: {}", validate_gas(account, fixtures::TX_HASH, hybrid_falcon_tx_signature()));
}

#[test]
fn test_gas_pq_only_falcon() {
    let account = deploy_fresh(0, SCHEME_FALCON_512, MODE_PQ_ONLY, fixtures::falcon_public_key());
    let signature = pq_only_signature(SCHEME_FALCON_512, fixtures::falcon_tx());
    println!("PQ-only Falcon-512: {}", validate_gas(account, fixtures::TX_HASH, signature));
}
