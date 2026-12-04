//! SRC5, SNIP-6 (both spellings), SNIP-9 outside execution v2 and declare validation.

use bramble_pq_account::interface::{IPQ_ACCOUNT_ID, SCHEME_SLH_DSA_BLAKE2S_128S};
use openzeppelin_interfaces::accounts::{
    IDeclarerDispatcher, IDeclarerDispatcherTrait, ISRC6CamelOnlyDispatcher,
    ISRC6CamelOnlyDispatcherTrait, ISRC6_ID,
};
use openzeppelin_interfaces::introspection::{ISRC5Dispatcher, ISRC5DispatcherTrait, ISRC5_ID};
use openzeppelin_interfaces::src9::{
    ISRC9_V2Dispatcher, ISRC9_V2DispatcherTrait, ISRC9_V2_ID, OutsideExecution,
};
use snforge_std::start_cheat_block_timestamp_global;
use crate::fixtures;
use crate::utils::{
    deploy_hybrid_slh, hybrid_signature, hybrid_slh_tx_signature, pq_class, set_tx, stark_key,
    with_change,
};

#[test]
fn test_src5_interfaces() {
    let account = deploy_hybrid_slh();
    let src5 = ISRC5Dispatcher { contract_address: account };
    assert!(src5.supports_interface(ISRC5_ID));
    assert!(src5.supports_interface(ISRC6_ID));
    assert!(src5.supports_interface(ISRC9_V2_ID));
    assert!(src5.supports_interface(IPQ_ACCOUNT_ID));
    assert!(!src5.supports_interface(0x1234));
}

#[test]
fn test_ipq_account_id_matches_its_selectors() {
    let selectors: Array<felt252> = array![
        selector!("get_pq_scheme()->u8"), selector!("get_pq_mode()->u8"),
        selector!("get_pq_public_key()->Array<felt252>"),
        selector!("initialize_pq(u8,u8,Array<felt252>,Array<felt252>)->()"),
        selector!("set_pq_signer(u8,Array<felt252>,Array<felt252>)->()"),
        selector!("set_pq_only()->()"), selector!("set_hybrid(felt252,Array<felt252>)->()"),
    ];
    let mut id: u256 = 0;
    for selector in selectors {
        let value: u256 = selector.into();
        id = id ^ value;
    }
    let id: felt252 = id.try_into().unwrap();
    assert_eq!(id, IPQ_ACCOUNT_ID);
}

#[test]
fn test_camel_case_is_valid_signature() {
    let account = deploy_hybrid_slh();
    let camel = ISRC6CamelOnlyDispatcher { contract_address: account };
    assert_eq!(camel.isValidSignature(fixtures::TX_HASH, hybrid_slh_tx_signature()), starknet::VALIDATED);
    assert_eq!(camel.isValidSignature(fixtures::TX_HASH, with_change(hybrid_slh_tx_signature(), 9, 1)), 0);
}

#[test]
fn test_validate_declare() {
    let account = deploy_hybrid_slh();
    set_tx(fixtures::TX_HASH, hybrid_slh_tx_signature().span());
    let result = IDeclarerDispatcher { contract_address: account }
        .__validate_declare__(pq_class().into());
    assert_eq!(result, starknet::VALIDATED);
}

fn outside_execution() -> OutsideExecution {
    OutsideExecution {
        caller: 'ANY_CALLER'.try_into().unwrap(),
        nonce: fixtures::SNIP9_NONCE,
        execute_after: 0,
        execute_before: fixtures::SNIP9_BEFORE,
        calls: array![].span(),
    }
}

fn snip9_signature() -> Array<felt252> {
    hybrid_signature(
        SCHEME_SLH_DSA_BLAKE2S_128S, stark_key(), fixtures::SNIP9_HASH, fixtures::slh_a_snip9(),
    )
}

#[test]
fn test_outside_execution_v2() {
    let account = deploy_hybrid_slh();
    start_cheat_block_timestamp_global(1000);
    let src9 = ISRC9_V2Dispatcher { contract_address: account };
    assert!(src9.is_valid_outside_execution_nonce(fixtures::SNIP9_NONCE));
    src9.execute_from_outside_v2(outside_execution(), snip9_signature().span());
    assert!(!src9.is_valid_outside_execution_nonce(fixtures::SNIP9_NONCE));
}

#[test]
#[should_panic(expected: 'SRC9: invalid signature')]
fn test_outside_execution_rejects_tampered_signature() {
    let account = deploy_hybrid_slh();
    start_cheat_block_timestamp_global(1000);
    ISRC9_V2Dispatcher { contract_address: account }
        .execute_from_outside_v2(outside_execution(), with_change(snip9_signature(), 300, 1).span());
}

#[test]
#[should_panic(expected: 'SRC9: duplicated nonce')]
fn test_outside_execution_rejects_replay() {
    let account = deploy_hybrid_slh();
    start_cheat_block_timestamp_global(1000);
    let src9 = ISRC9_V2Dispatcher { contract_address: account };
    src9.execute_from_outside_v2(outside_execution(), snip9_signature().span());
    src9.execute_from_outside_v2(outside_execution(), snip9_signature().span());
}
