//! In-place upgrade from OpenZeppelin's `AccountUpgradeable` 3.0: same address, balances,
//! approvals and Stark key; the class behaves like the preset until a post-quantum key is
//! set, and the wallet's single multicall (upgrade + initialize_pq) switches it over.

use bramble_pq_account::interface::{
    IPQ_ACCOUNT_ID, IPqAccountDispatcherTrait, MODE_HYBRID, MODE_PQ_ONLY, SCHEME_FALCON_512,
    SCHEME_NONE, SCHEME_SLH_DSA_BLAKE2S_128S,
};
use openzeppelin_interfaces::accounts::{IPublicKeyDispatcher, IPublicKeyDispatcherTrait};
use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
use openzeppelin_interfaces::introspection::{ISRC5Dispatcher, ISRC5DispatcherTrait};
use snforge_std::{ContractClassTrait, DeclareResultTrait, declare, get_class_hash};
use starknet::ContractAddress;
use crate::fixtures;
use crate::utils::{
    accepts, as_self, call, deploy_oz_account, hybrid_signature, hybrid_slh_tx_signature,
    initialize_pq_call, pq, pq_class, pq_only_signature, send, stark_key, stark_sign,
    upgrade_address, upgrade_call,
};

const SUPPLY: u256 = 1_000_000;
const ALLOWANCE: u256 = 1234;

fn spender() -> ContractAddress {
    'SPENDER'.try_into().unwrap()
}

fn recipient() -> ContractAddress {
    'RECIPIENT'.try_into().unwrap()
}

fn deploy_token(holder: ContractAddress) -> IERC20Dispatcher {
    let class = declare("ERC20Upgradeable").unwrap().contract_class();
    let mut calldata = array![];
    let name: ByteArray = "Test";
    let symbol: ByteArray = "TST";
    name.serialize(ref calldata);
    symbol.serialize(ref calldata);
    SUPPLY.serialize(ref calldata);
    holder.serialize(ref calldata);
    holder.serialize(ref calldata);
    let (address, _) = class.deploy(@calldata).unwrap();
    IERC20Dispatcher { contract_address: address }
}

/// The preset account holding tokens with an approval outstanding, as a user's would.
fn setup_oz_with_assets() -> (ContractAddress, IERC20Dispatcher) {
    let account = deploy_oz_account();
    let token = deploy_token(account);
    let (r, s) = stark_sign(stark_key(), fixtures::TX_HASH);
    let mut approve = array![];
    spender().serialize(ref approve);
    ALLOWANCE.serialize(ref approve);
    send(account, array![r, s], array![call(token.contract_address, selector!("approve"), approve)]);
    assert_eq!(token.allowance(account, spender()), ALLOWANCE);
    (account, token)
}

fn bare_stark_signature() -> Array<felt252> {
    let (r, s) = stark_sign(stark_key(), fixtures::TX_HASH);
    array![r, s]
}

fn transfer_call(token: IERC20Dispatcher, amount: u256) -> starknet::account::Call {
    let mut calldata = array![];
    recipient().serialize(ref calldata);
    amount.serialize(ref calldata);
    call(token.contract_address, selector!("transfer"), calldata)
}

#[test]
fn test_upgrade_and_initialize_hybrid_in_one_transaction() {
    let (account, token) = setup_oz_with_assets();
    let new_class = pq_class();
    send(
        account,
        bare_stark_signature(),
        array![
            upgrade_call(account, new_class),
            initialize_pq_call(
                account, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_a_public_key(),
                fixtures::pop_slh_a_upgrade(),
            ),
        ],
    );
    // Same address, new class, everything kept.
    assert_eq!(account, upgrade_address());
    assert_eq!(get_class_hash(account), new_class);
    assert_eq!(token.balance_of(account), SUPPLY);
    assert_eq!(token.allowance(account, spender()), ALLOWANCE);
    assert_eq!(IPublicKeyDispatcher { contract_address: account }.get_public_key(), stark_key().public_key);
    assert_eq!(pq(account).get_pq_scheme(), SCHEME_SLH_DSA_BLAKE2S_128S);
    assert_eq!(pq(account).get_pq_mode(), MODE_HYBRID);
    let src5 = ISRC5Dispatcher { contract_address: account };
    assert!(src5.supports_interface(IPQ_ACCOUNT_ID));
    assert!(src5.supports_interface(openzeppelin_interfaces::accounts::ISRC6_ID));
    assert!(src5.supports_interface(openzeppelin_interfaces::src9::ISRC9_V2_ID));
    // The Stark key alone no longer authorises anything.
    assert!(!accepts(account, bare_stark_signature()));
    // The assets move under a hybrid signature.
    send(account, hybrid_slh_tx_signature(), array![transfer_call(token, 1000)]);
    assert_eq!(token.balance_of(recipient()), 1000);
}

#[test]
fn test_upgrade_alone_behaves_like_the_preset() {
    let (account, token) = setup_oz_with_assets();
    send(account, bare_stark_signature(), array![upgrade_call(account, pq_class())]);
    assert_eq!(pq(account).get_pq_scheme(), SCHEME_NONE);
    assert_eq!(pq(account).get_pq_mode(), 0);
    assert_eq!(pq(account).get_pq_public_key(), array![]);
    assert!(!ISRC5Dispatcher { contract_address: account }.supports_interface(IPQ_ACCOUNT_ID));
    // Still a working Stark account: it can move funds and set its key later.
    assert!(accepts(account, bare_stark_signature()));
    send(account, bare_stark_signature(), array![transfer_call(token, 5)]);
    send(
        account,
        bare_stark_signature(),
        array![
            initialize_pq_call(
                account, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_a_public_key(),
                fixtures::pop_slh_a_upgrade(),
            ),
        ],
    );
    assert!(accepts(account, hybrid_slh_tx_signature()));
}

#[test]
fn test_upgrade_to_pq_only_falcon() {
    let (account, token) = setup_oz_with_assets();
    send(
        account,
        bare_stark_signature(),
        array![
            upgrade_call(account, pq_class()),
            initialize_pq_call(
                account, SCHEME_FALCON_512, MODE_PQ_ONLY, fixtures::falcon_public_key(),
                fixtures::pop_falcon_upgrade(),
            ),
        ],
    );
    assert_eq!(IPublicKeyDispatcher { contract_address: account }.get_public_key(), 0);
    assert_eq!(pq(account).get_pq_mode(), MODE_PQ_ONLY);
    let signature = pq_only_signature(SCHEME_FALCON_512, fixtures::falcon_tx());
    assert!(accepts(account, signature.clone()));
    assert!(!accepts(account, bare_stark_signature()));
    send(account, signature, array![transfer_call(token, 7)]);
    assert_eq!(token.balance_of(recipient()), 7);
}

#[test]
#[should_panic(expected: 'PqAccount: invalid pq proof')]
fn test_initialize_rejects_proof_for_another_account() {
    let account = deploy_oz_account();
    send(account, bare_stark_signature(), array![upgrade_call(account, pq_class())]);
    as_self(account);
    pq(account)
        .initialize_pq(
            SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_a_public_key(),
            fixtures::pop_slh_a_fresh(),
        );
}

#[test]
#[should_panic(expected: 'PqAccount: invalid pq proof')]
fn test_initialize_rejects_proof_by_another_key() {
    let account = deploy_oz_account();
    send(account, bare_stark_signature(), array![upgrade_call(account, pq_class())]);
    as_self(account);
    pq(account)
        .initialize_pq(
            SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_a_public_key(),
            fixtures::pop_slh_b_upgrade(),
        );
}

#[test]
#[should_panic(expected: 'PqAccount: unknown scheme')]
fn test_initialize_rejects_unknown_scheme() {
    let account = deploy_oz_account();
    send(account, bare_stark_signature(), array![upgrade_call(account, pq_class())]);
    as_self(account);
    pq(account).initialize_pq(3, MODE_HYBRID, fixtures::slh_a_public_key(), fixtures::pop_slh_a_upgrade());
}

#[test]
#[should_panic(expected: 'PqAccount: already initialized')]
fn test_initialize_only_once() {
    let account = deploy_oz_account();
    send(
        account,
        bare_stark_signature(),
        array![
            upgrade_call(account, pq_class()),
            initialize_pq_call(
                account, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_a_public_key(),
                fixtures::pop_slh_a_upgrade(),
            ),
        ],
    );
    as_self(account);
    pq(account)
        .initialize_pq(
            SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_b_public_key(),
            fixtures::pop_slh_b_upgrade(),
        );
}

#[test]
#[should_panic(expected: 'Account: unauthorized')]
fn test_initialize_only_by_self() {
    let account = deploy_oz_account();
    send(account, bare_stark_signature(), array![upgrade_call(account, pq_class())]);
    pq(account)
        .initialize_pq(
            SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_a_public_key(),
            fixtures::pop_slh_a_upgrade(),
        );
}

#[test]
fn test_hybrid_upgraded_account_rejects_stark_key_from_another_signer() {
    let account = deploy_oz_account();
    send(
        account,
        bare_stark_signature(),
        array![
            upgrade_call(account, pq_class()),
            initialize_pq_call(
                account, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_HYBRID, fixtures::slh_a_public_key(),
                fixtures::pop_slh_a_upgrade(),
            ),
        ],
    );
    assert!(
        !accepts(
            account,
            hybrid_signature(
                SCHEME_SLH_DSA_BLAKE2S_128S, crate::utils::stark_key_2(), fixtures::TX_HASH,
                fixtures::slh_a_tx(),
            ),
        ),
    );
}
