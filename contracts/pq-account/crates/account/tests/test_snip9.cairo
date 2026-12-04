//! SNIP-9 outside execution v2 under each post-quantum signer, and the Stark key alone
//! refused once a post-quantum key is set.

use bramble_pq_account::interface::{
    MODE_PQ_ONLY, SCHEME_FALCON_512, SCHEME_SLH_DSA_BLAKE2S_128S,
};
use openzeppelin_interfaces::src9::{ISRC9_V2Dispatcher, ISRC9_V2DispatcherTrait};
use snforge_std::start_cheat_block_timestamp_global;
use starknet::ContractAddress;
use crate::fixtures;
use crate::utils::{
    deploy_fresh, deploy_hybrid_slh, outside_execution, pq_only_signature, stark_key, stark_sign,
};

fn execute_from_outside(account: ContractAddress, signature: Array<felt252>) {
    start_cheat_block_timestamp_global(1000);
    let src9 = ISRC9_V2Dispatcher { contract_address: account };
    src9.execute_from_outside_v2(outside_execution(), signature.span());
    assert!(!src9.is_valid_outside_execution_nonce(fixtures::SNIP9_NONCE));
}

#[test]
fn test_outside_execution_pq_only_slh() {
    let account = deploy_fresh(
        0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key(),
    );
    execute_from_outside(
        account, pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_snip9()),
    );
}

#[test]
fn test_outside_execution_pq_only_falcon() {
    let account = deploy_fresh(0, SCHEME_FALCON_512, MODE_PQ_ONLY, fixtures::falcon_public_key());
    execute_from_outside(account, pq_only_signature(SCHEME_FALCON_512, fixtures::falcon_snip9()));
}

#[test]
#[should_panic(expected: 'SRC9: invalid signature')]
fn test_outside_execution_refuses_stark_only_signature() {
    let account = deploy_hybrid_slh();
    let (r, s) = stark_sign(stark_key(), fixtures::SNIP9_HASH);
    execute_from_outside(account, array![r, s]);
}
