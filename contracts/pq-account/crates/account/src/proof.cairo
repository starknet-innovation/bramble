//! Proof-of-possession messages for adding a signer.
//!
//! Before the account starts requiring a new key it checks a signature by that key, so a
//! typo or a key the owner does not hold can never lock the account. Each message is a
//! Poseidon hash bound to a domain tag, the chain and the account, so a proof made for one
//! account or network is useless for another. Proofs carry no nonce: replaying one only
//! re-adds the same key, and still needs a transaction every current signer authorised.

use core::hash::HashStateTrait;
use core::poseidon::PoseidonTrait;
use starknet::ContractAddress;

/// Domain tag for a post-quantum key proof.
pub const PQ_KEY_PROOF_DOMAIN: felt252 = 'bramble.pq.accept_pq_key.v1';
/// Domain tag for a Stark key proof when returning to hybrid mode.
pub const STARK_KEY_PROOF_DOMAIN: felt252 = 'bramble.pq.accept_stark_key.v1';

/// The message a new post-quantum key signs:
/// `poseidon(PQ_KEY_PROOF_DOMAIN, chain_id, account, scheme, len, ...public_key)`.
pub fn pq_key_proof_hash(
    chain_id: felt252, account: ContractAddress, scheme: u8, public_key: Span<felt252>,
) -> felt252 {
    let mut state = PoseidonTrait::new()
        .update(PQ_KEY_PROOF_DOMAIN)
        .update(chain_id)
        .update(account.into())
        .update(scheme.into())
        .update(public_key.len().into());
    for felt in public_key {
        state = state.update(*felt);
    }
    state.finalize()
}

/// The message a new Stark key signs when the account returns to hybrid mode:
/// `poseidon(STARK_KEY_PROOF_DOMAIN, chain_id, account, stark_public_key)`.
pub fn stark_key_proof_hash(
    chain_id: felt252, account: ContractAddress, stark_public_key: felt252,
) -> felt252 {
    PoseidonTrait::new()
        .update(STARK_KEY_PROOF_DOMAIN)
        .update(chain_id)
        .update(account.into())
        .update(stark_public_key)
        .finalize()
}
