//! Who may change the signers, what `initialize_pq` accepts, and that signer changes are
//! authorised by the full signature policy at `__validate__`, not only by the self-call check.

use bramble_pq_account::interface::{
    IPqAccountDispatcherTrait, MODE_HYBRID, MODE_PQ_ONLY, SCHEME_SLH_DSA_BLAKE2S_128S,
};
use bramble_pq_account::proof::stark_key_proof_hash;
use openzeppelin_interfaces::accounts::{
    IDeclarerDispatcher, IDeclarerDispatcherTrait, ISRC6DispatcherTrait,
};
use starknet::ContractAddress;
use crate::fixtures;
use crate::utils::{
    as_self, call, deploy_fresh, deploy_hybrid_slh, deploy_oz_account, hybrid_slh_tx_signature,
    initialize_pq_call, pq, pq_class, send, set_tx, src6, stark_key, stark_key_2, stark_sign,
    upgrade_call,
};

fn stark_only_signature(hash: felt252) -> Array<felt252> {
    let (r, s) = stark_sign(stark_key(), hash);
    array![r, s]
}

/// An OpenZeppelin account upgraded to this class with no post-quantum key yet.
fn upgraded_without_pq_key() -> ContractAddress {
    let account = deploy_oz_account();
    send(account, stark_only_signature(fixtures::TX_HASH), array![upgrade_call(account, pq_class())]);
    account
}

/// An OpenZeppelin account upgraded and switched to hybrid SLH-DSA in one transaction.
fn upgraded_hybrid() -> ContractAddress {
    let account = deploy_oz_account();
    send(
        account,
        stark_only_signature(fixtures::TX_HASH),
        array![
            upgrade_call(account, pq_class()),
            initialize_pq_call(
                account, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_a_public_key(),
                fixtures::pop_slh_a_upgrade(),
            ),
        ],
    );
    account
}

fn rotate_to_slh_b_call(account: ContractAddress) -> starknet::account::Call {
    let mut calldata = array![SCHEME_SLH_DSA_BLAKE2S_128S.into()];
    fixtures::slh_b_public_key().serialize(ref calldata);
    fixtures::pop_slh_b_fresh().serialize(ref calldata);
    call(account, selector!("set_pq_signer"), calldata)
}

#[test]
#[should_panic(expected: 'Account: unauthorized')]
fn test_set_pq_only_only_by_self() {
    let account = deploy_hybrid_slh();
    pq(account).set_pq_only();
}

#[test]
#[should_panic(expected: 'Account: unauthorized')]
fn test_set_hybrid_only_by_self_even_with_valid_proof() {
    let account = deploy_fresh(
        0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key(),
    );
    let new_key = stark_key_2();
    let (r, s) = stark_sign(
        new_key, stark_key_proof_hash(fixtures::CHAIN_ID, account, new_key.public_key),
    );
    pq(account).set_hybrid(new_key.public_key, array![r, s]);
}

#[test]
#[should_panic(expected: 'PqAccount: invalid pq key')]
fn test_initialize_rejects_falcon_sized_key_for_slh() {
    let account = upgraded_without_pq_key();
    as_self(account);
    pq(account)
        .initialize_pq(
            SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::falcon_public_key(),
            fixtures::pop_falcon_upgrade(),
        );
}

#[test]
#[should_panic(expected: 'PqAccount: unknown mode')]
fn test_initialize_rejects_mode_zero() {
    let account = upgraded_without_pq_key();
    as_self(account);
    pq(account)
        .initialize_pq(
            SCHEME_SLH_DSA_BLAKE2S_128S, 0, fixtures::slh_a_public_key(),
            fixtures::pop_slh_a_upgrade(),
        );
}

#[test]
#[should_panic(expected: 'PqAccount: unknown mode')]
fn test_initialize_rejects_mode_three() {
    let account = upgraded_without_pq_key();
    as_self(account);
    pq(account)
        .initialize_pq(
            SCHEME_SLH_DSA_BLAKE2S_128S, 3, fixtures::slh_a_public_key(),
            fixtures::pop_slh_a_upgrade(),
        );
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_rotation_signed_by_stark_only_refused_at_validate() {
    let account = deploy_hybrid_slh();
    set_tx(fixtures::TX_HASH, stark_only_signature(fixtures::TX_HASH).span());
    src6(account).__validate__(array![rotate_to_slh_b_call(account)]);
}

#[test]
fn test_rotation_signed_by_both_passes_validate() {
    let account = deploy_hybrid_slh();
    send(account, hybrid_slh_tx_signature(), array![rotate_to_slh_b_call(account)]);
    assert_eq!(pq(account).get_pq_public_key(), fixtures::slh_b_public_key());
}

#[test]
fn test_upgraded_account_refuses_stark_only_snip6() {
    let account = upgraded_hybrid();
    let signature = stark_only_signature(fixtures::TX_HASH);
    assert_eq!(src6(account).is_valid_signature(fixtures::TX_HASH, signature), 0);
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_upgraded_account_refuses_stark_only_validate() {
    let account = upgraded_hybrid();
    set_tx(fixtures::TX_HASH, stark_only_signature(fixtures::TX_HASH).span());
    src6(account).__validate__(array![]);
}

#[test]
#[should_panic(expected: 'Account: invalid signature')]
fn test_upgraded_account_refuses_stark_only_declare() {
    let account = upgraded_hybrid();
    set_tx(fixtures::TX_HASH, stark_only_signature(fixtures::TX_HASH).span());
    IDeclarerDispatcher { contract_address: account }.__validate_declare__(pq_class().into());
}

/// Stark ECDSA malleability, inherited from OpenZeppelin: `(r, n - s)` verifies like `(r, s)`.
/// Replay protection comes from nonces, never from signature bytes.
#[test]
fn test_stark_signature_malleability_is_inherited() {
    let account = upgraded_without_pq_key();
    let (r, s) = stark_sign(stark_key(), fixtures::TX_HASH);
    let order: u256 = 0x800000000000010ffffffffffffffffb781126dcae7b2321e66a241adc64d2f;
    let s_value: u256 = s.into();
    let flipped: felt252 = (order - s_value).try_into().unwrap();
    assert_eq!(src6(account).is_valid_signature(fixtures::TX_HASH, array![r, s]), starknet::VALIDATED);
    assert_eq!(
        src6(account).is_valid_signature(fixtures::TX_HASH, array![r, flipped]), starknet::VALIDATED,
    );
}
