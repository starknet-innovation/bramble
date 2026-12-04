//! Signer management by self-call: key rotation, scheme change, mode switches, Stark key
//! rotation and class upgrades.

use bramble_pq_account::interface::{
    IPqAccountDispatcherTrait, MODE_HYBRID, MODE_PQ_ONLY, SCHEME_FALCON_512,
    SCHEME_SLH_DSA_BLAKE2S_128S,
};
use bramble_pq_account::proof::stark_key_proof_hash;
use core::hash::{HashStateExTrait, HashStateTrait};
use core::poseidon::PoseidonTrait;
use openzeppelin_interfaces::accounts::{IPublicKeyDispatcher, IPublicKeyDispatcherTrait};
use openzeppelin_interfaces::upgrades::{IUpgradeableDispatcher, IUpgradeableDispatcherTrait};
use snforge_std::{DeclareResultTrait, declare, get_class_hash};
use crate::fixtures;
use crate::utils::{
    accepts, as_self, deploy_fresh, deploy_hybrid_slh, hybrid_falcon_tx_signature,
    hybrid_signature, hybrid_slh_tx_signature, pq, pq_only_signature, stark_key, stark_key_2,
    stark_sign,
};

#[test]
fn test_rotate_slh_key() {
    let account = deploy_hybrid_slh();
    as_self(account);
    pq(account)
        .set_pq_signer(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_b_public_key(), fixtures::pop_slh_b_fresh());
    assert_eq!(pq(account).get_pq_public_key(), fixtures::slh_b_public_key());
    assert_eq!(pq(account).get_pq_mode(), MODE_HYBRID);
    assert!(!accepts(account, hybrid_slh_tx_signature()));
    assert!(
        accepts(
            account,
            hybrid_signature(SCHEME_SLH_DSA_BLAKE2S_128S, stark_key(), fixtures::TX_HASH, fixtures::slh_b_tx()),
        ),
    );
}

#[test]
fn test_change_scheme_to_falcon_and_back() {
    let account = deploy_hybrid_slh();
    as_self(account);
    pq(account).set_pq_signer(SCHEME_FALCON_512, fixtures::falcon_public_key(), fixtures::pop_falcon_fresh());
    assert_eq!(pq(account).get_pq_scheme(), SCHEME_FALCON_512);
    assert_eq!(pq(account).get_pq_public_key(), fixtures::falcon_public_key());
    assert!(accepts(account, hybrid_falcon_tx_signature()));
    assert!(!accepts(account, hybrid_slh_tx_signature()));
    // Back to SLH-DSA: the 29-felt Falcon key is fully replaced by the 2-felt key.
    pq(account)
        .set_pq_signer(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_public_key(), fixtures::pop_slh_a_fresh());
    assert_eq!(pq(account).get_pq_public_key(), fixtures::slh_a_public_key());
    assert!(accepts(account, hybrid_slh_tx_signature()));
    assert!(!accepts(account, hybrid_falcon_tx_signature()));
}

#[test]
#[should_panic(expected: 'PqAccount: invalid pq proof')]
fn test_rotation_rejects_proof_for_another_account() {
    let account = deploy_hybrid_slh();
    as_self(account);
    pq(account)
        .set_pq_signer(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_b_public_key(), fixtures::pop_slh_b_upgrade());
}

#[test]
#[should_panic(expected: 'PqAccount: invalid pq proof')]
fn test_rotation_rejects_proof_under_another_scheme() {
    // A Falcon proof framed as scheme 1 verifies nothing.
    let account = deploy_hybrid_slh();
    as_self(account);
    pq(account)
        .set_pq_signer(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_b_public_key(), fixtures::pop_falcon_fresh());
}

#[test]
#[should_panic(expected: 'PqAccount: invalid pq key')]
fn test_rotation_rejects_misshaped_key() {
    let account = deploy_hybrid_slh();
    as_self(account);
    pq(account).set_pq_signer(SCHEME_FALCON_512, fixtures::slh_b_public_key(), fixtures::pop_falcon_fresh());
}

#[test]
#[should_panic(expected: 'Account: unauthorized')]
fn test_rotation_only_by_self() {
    let account = deploy_hybrid_slh();
    pq(account)
        .set_pq_signer(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_b_public_key(), fixtures::pop_slh_b_fresh());
}

#[test]
fn test_switch_to_pq_only_and_back() {
    let account = deploy_hybrid_slh();
    let public_key = IPublicKeyDispatcher { contract_address: account };
    as_self(account);
    pq(account).set_pq_only();
    assert_eq!(pq(account).get_pq_mode(), MODE_PQ_ONLY);
    assert_eq!(public_key.get_public_key(), 0);
    assert!(accepts(account, pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_tx())));
    assert!(!accepts(account, hybrid_slh_tx_signature()));

    let new_key = stark_key_2();
    let message = stark_key_proof_hash(fixtures::CHAIN_ID, account, new_key.public_key);
    let (r, s) = stark_sign(new_key, message);
    pq(account).set_hybrid(new_key.public_key, array![r, s]);
    assert_eq!(pq(account).get_pq_mode(), MODE_HYBRID);
    assert_eq!(public_key.get_public_key(), new_key.public_key);
    assert!(
        accepts(
            account,
            hybrid_signature(SCHEME_SLH_DSA_BLAKE2S_128S, new_key, fixtures::TX_HASH, fixtures::slh_a_tx()),
        ),
    );
    assert!(!accepts(account, pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_tx())));
}

#[test]
#[should_panic(expected: 'PqAccount: invalid stark proof')]
fn test_set_hybrid_rejects_proof_by_another_key() {
    let account = deploy_fresh(0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key());
    let message = stark_key_proof_hash(fixtures::CHAIN_ID, account, stark_key_2().public_key);
    let (r, s) = stark_sign(stark_key(), message);
    as_self(account);
    pq(account).set_hybrid(stark_key_2().public_key, array![r, s]);
}

#[test]
#[should_panic(expected: 'PqAccount: wrong mode')]
fn test_set_hybrid_only_from_pq_only() {
    let account = deploy_hybrid_slh();
    as_self(account);
    pq(account).set_hybrid(stark_key_2().public_key, array![0, 0]);
}

#[test]
#[should_panic(expected: 'PqAccount: wrong mode')]
fn test_set_pq_only_only_from_hybrid() {
    let account = deploy_fresh(0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key());
    as_self(account);
    pq(account).set_pq_only();
}

fn accept_ownership_hash(account: starknet::ContractAddress, current: felt252) -> felt252 {
    PoseidonTrait::new()
        .update_with('StarkNet Message')
        .update_with('accept_ownership')
        .update_with(account)
        .update_with(current)
        .finalize()
}

#[test]
fn test_rotate_stark_key_in_hybrid_mode() {
    let account = deploy_hybrid_slh();
    let new_key = stark_key_2();
    let (r, s) = stark_sign(new_key, accept_ownership_hash(account, stark_key().public_key));
    as_self(account);
    IPublicKeyDispatcher { contract_address: account }.set_public_key(new_key.public_key, array![r, s].span());
    assert!(
        accepts(
            account,
            hybrid_signature(SCHEME_SLH_DSA_BLAKE2S_128S, new_key, fixtures::TX_HASH, fixtures::slh_a_tx()),
        ),
    );
    assert!(!accepts(account, hybrid_slh_tx_signature()));
}

#[test]
#[should_panic(expected: 'PqAccount: wrong mode')]
fn test_no_stark_rotation_in_pq_only_mode() {
    let account = deploy_fresh(0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key());
    let new_key = stark_key_2();
    let (r, s) = stark_sign(new_key, accept_ownership_hash(account, 0));
    as_self(account);
    IPublicKeyDispatcher { contract_address: account }.set_public_key(new_key.public_key, array![r, s].span());
}

#[test]
fn test_upgrade_by_self_keeps_signers_in_storage() {
    // A later class version reads the same storage; here the preset reads the Stark key.
    let account = deploy_hybrid_slh();
    let oz_class = *declare("AccountUpgradeable").unwrap().contract_class().class_hash;
    as_self(account);
    IUpgradeableDispatcher { contract_address: account }.upgrade(oz_class);
    assert_eq!(get_class_hash(account), oz_class);
    assert_eq!(IPublicKeyDispatcher { contract_address: account }.get_public_key(), stark_key().public_key);
}

#[test]
#[should_panic(expected: 'Account: unauthorized')]
fn test_upgrade_only_by_self() {
    let account = deploy_hybrid_slh();
    let oz_class = *declare("AccountUpgradeable").unwrap().contract_class().class_hash;
    IUpgradeableDispatcher { contract_address: account }.upgrade(oz_class);
}
