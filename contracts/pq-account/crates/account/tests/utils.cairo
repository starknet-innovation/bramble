//! Shared setup for the account tests: deployment at the fixture addresses, transaction
//! cheats, signature layouts and self-calls.

use bramble_pq_account::interface::{
    IPqAccountDispatcher, MODE_HYBRID, SCHEME_FALCON_512, SCHEME_SLH_DSA_BLAKE2S_128S,
    SIGNATURE_FORMAT_VERSION,
};
use openzeppelin_interfaces::accounts::{ISRC6Dispatcher, ISRC6DispatcherTrait};
use openzeppelin_interfaces::src9::OutsideExecution;
use snforge_std::signature::stark_curve::{
    StarkCurveKeyPair, StarkCurveKeyPairImpl, StarkCurveSignerImpl,
};
use snforge_std::{
    CheatSpan, ContractClassTrait, DeclareResultTrait, cheat_caller_address, declare,
    start_cheat_caller_address,
    start_cheat_chain_id_global, start_cheat_signature_global,
    start_cheat_transaction_hash_global, start_cheat_transaction_version_global,
};
use starknet::account::Call;
use starknet::{ClassHash, ContractAddress};
use crate::fixtures;

pub const STARK_SECRET: felt252 = 0x5ec2e7_57a2c;
pub const STARK_SECRET_2: felt252 = 0x5ec2e7_57a2c_2;

pub fn stark_key() -> StarkCurveKeyPair {
    StarkCurveKeyPairImpl::from_secret_key(STARK_SECRET)
}

pub fn stark_key_2() -> StarkCurveKeyPair {
    StarkCurveKeyPairImpl::from_secret_key(STARK_SECRET_2)
}

pub fn stark_sign(key: StarkCurveKeyPair, hash: felt252) -> (felt252, felt252) {
    key.sign(hash).unwrap()
}

pub fn fresh_address() -> ContractAddress {
    fixtures::FRESH_ACCOUNT.try_into().unwrap()
}

pub fn upgrade_address() -> ContractAddress {
    fixtures::UPGRADE_ACCOUNT.try_into().unwrap()
}

pub fn pq_class() -> ClassHash {
    *declare("BramblePqAccount").unwrap().contract_class().class_hash
}

/// Constructor calldata of the post-quantum account.
pub fn ctor_calldata(
    stark_public_key: felt252, scheme: u8, mode: u8, pq_public_key: Array<felt252>,
) -> Array<felt252> {
    let mut calldata = array![stark_public_key, scheme.into(), mode.into()];
    pq_public_key.serialize(ref calldata);
    calldata
}

/// Deploys the post-quantum account at `FRESH_ACCOUNT` on the fixture chain.
pub fn try_deploy_fresh(
    stark_public_key: felt252, scheme: u8, mode: u8, pq_public_key: Array<felt252>,
) -> Result<ContractAddress, Array<felt252>> {
    set_chain();
    let class = declare("BramblePqAccount").unwrap().contract_class();
    match class
        .deploy_at(@ctor_calldata(stark_public_key, scheme, mode, pq_public_key), fresh_address()) {
        Result::Ok((address, _)) => Result::Ok(address),
        Result::Err(err) => Result::Err(err),
    }
}

pub fn deploy_fresh(
    stark_public_key: felt252, scheme: u8, mode: u8, pq_public_key: Array<felt252>,
) -> ContractAddress {
    try_deploy_fresh(stark_public_key, scheme, mode, pq_public_key).unwrap()
}

/// The default fresh account: hybrid, Stark key `stark_key()`, SLH-DSA key A.
pub fn deploy_hybrid_slh() -> ContractAddress {
    deploy_fresh(
        stark_key().public_key,
        SCHEME_SLH_DSA_BLAKE2S_128S,
        MODE_HYBRID,
        fixtures::slh_a_public_key(),
    )
}

/// Deploys OpenZeppelin's `AccountUpgradeable` 3.0 preset at `UPGRADE_ACCOUNT`.
pub fn deploy_oz_account() -> ContractAddress {
    set_chain();
    let class = declare("AccountUpgradeable").unwrap().contract_class();
    let (address, _) = class.deploy_at(@array![stark_key().public_key], upgrade_address()).unwrap();
    address
}

pub fn set_chain() {
    start_cheat_chain_id_global(fixtures::CHAIN_ID);
    start_cheat_transaction_version_global(3);
}

/// Sets the transaction hash and signature every call sees.
pub fn set_tx(hash: felt252, signature: Span<felt252>) {
    start_cheat_transaction_hash_global(hash);
    start_cheat_signature_global(signature);
}

/// `[version, scheme, r, s, ...pq]`.
pub fn hybrid_signature(
    scheme: u8, key: StarkCurveKeyPair, hash: felt252, pq: Array<felt252>,
) -> Array<felt252> {
    let (r, s) = stark_sign(key, hash);
    let mut out = array![SIGNATURE_FORMAT_VERSION, scheme.into(), r, s];
    out.append_span(pq.span());
    out
}

/// `[version, scheme, ...pq]`.
pub fn pq_only_signature(scheme: u8, pq: Array<felt252>) -> Array<felt252> {
    let mut out = array![SIGNATURE_FORMAT_VERSION, scheme.into()];
    out.append_span(pq.span());
    out
}

pub fn hybrid_slh_tx_signature() -> Array<felt252> {
    hybrid_signature(
        SCHEME_SLH_DSA_BLAKE2S_128S, stark_key(), fixtures::TX_HASH, fixtures::slh_a_tx(),
    )
}

pub fn hybrid_falcon_tx_signature() -> Array<felt252> {
    hybrid_signature(SCHEME_FALCON_512, stark_key(), fixtures::TX_HASH, fixtures::falcon_tx())
}

pub fn src6(address: ContractAddress) -> ISRC6Dispatcher {
    ISRC6Dispatcher { contract_address: address }
}

pub fn pq(address: ContractAddress) -> IPqAccountDispatcher {
    IPqAccountDispatcher { contract_address: address }
}

/// Whether `signature` over `TX_HASH` is valid for the account (SNIP-6).
pub fn accepts(address: ContractAddress, signature: Array<felt252>) -> bool {
    src6(address).is_valid_signature(fixtures::TX_HASH, signature) == starknet::VALIDATED
}

/// Runs `__validate__` then `__execute__` as the protocol would, under `signature` over
/// `TX_HASH`.
pub fn send(address: ContractAddress, signature: Array<felt252>, calls: Array<Call>) {
    set_tx(fixtures::TX_HASH, signature.span());
    let account = src6(address);
    assert_eq!(account.__validate__(calls.clone()), starknet::VALIDATED);
    // Only the protocol's call into `__execute__` has caller 0; the account's calls to
    // itself from there keep the account as caller.
    cheat_caller_address(address, 0.try_into().unwrap(), CheatSpan::TargetCalls(1));
    account.__execute__(calls);
}

/// Makes the account's own entrypoints see the account as caller, as in a self-call.
pub fn as_self(address: ContractAddress) {
    start_cheat_caller_address(address, address);
}

pub fn call(to: ContractAddress, selector: felt252, calldata: Array<felt252>) -> Call {
    Call { to, selector, calldata: calldata.span() }
}

pub fn upgrade_call(address: ContractAddress, class_hash: ClassHash) -> Call {
    call(address, selector!("upgrade"), array![class_hash.into()])
}

pub fn initialize_pq_call(
    address: ContractAddress,
    scheme: u8,
    mode: u8,
    public_key: Array<felt252>,
    proof: Array<felt252>,
) -> Call {
    let mut calldata = array![scheme.into(), mode.into()];
    public_key.serialize(ref calldata);
    proof.serialize(ref calldata);
    call(address, selector!("initialize_pq"), calldata)
}

/// `array` with `delta` added to the element at `index`.
pub fn with_change(array: Array<felt252>, index: u32, delta: felt252) -> Array<felt252> {
    let mut out = array![];
    let mut i = 0;
    for value in array.span() {
        out.append(if i == index {
            *value + delta
        } else {
            *value
        });
        i += 1;
    }
    out
}

/// The SNIP-9 outside execution the fixtures sign for `FRESH_ACCOUNT` (`SNIP9_HASH`): no
/// calls, any caller named `ANY_CALLER`.
pub fn outside_execution() -> OutsideExecution {
    OutsideExecution {
        caller: 'ANY_CALLER'.try_into().unwrap(),
        nonce: fixtures::SNIP9_NONCE,
        execute_after: 0,
        execute_before: fixtures::SNIP9_BEFORE,
        calls: array![].span(),
    }
}
