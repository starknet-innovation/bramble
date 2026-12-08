//! Bramble post-quantum account.
//!
//! One class serves both ways into a post-quantum account:
//!
//! - **Create:** deploy with a Stark key (hybrid) or none (post-quantum only) and a
//!   post-quantum key. `__validate_deploy__` checks the deploy signature against both.
//! - **Upgrade in place:** an OpenZeppelin `AccountUpgradeable` 3.0 account calls
//!   `upgrade(this class)` and `initialize_pq(...)` in one multicall. The address, balances
//!   and approvals stay. Storage is laid out like the OpenZeppelin preset
//!   (`Account_public_key`, `SRC5_supported_interfaces`, `SRC9_nonces`), so the Stark key and
//!   used outside-execution nonces carry over. Until a post-quantum key is set the class
//!   validates exactly like the preset, so an upgrade on its own never locks the account.
//!
//! Signer changes (`initialize_pq`, `set_pq_signer`, `set_pq_only`, `set_hybrid`,
//! `set_public_key`, `upgrade`) are self-calls only, so they need a transaction signed by
//! every signer the account currently requires. New schemes ship as new class versions
//! through `upgrade`; storage persists across upgrades, so a later version keeps the signer.

#[starknet::contract(account)]
pub mod BramblePqAccount {
    use core::num::traits::Zero;
    use core::hash::{HashStateExTrait, HashStateTrait};
    use core::poseidon::PoseidonTrait;
    use openzeppelin_account::extensions::SRC9Component;
    use openzeppelin_account::utils::{is_tx_version_valid, is_valid_stark_signature};
    use openzeppelin_interfaces::accounts as oz;
    use openzeppelin_interfaces::upgrades::IUpgradeable;
    use openzeppelin_introspection::src5::SRC5Component;
    use openzeppelin_upgrades::UpgradeableComponent;
    use openzeppelin_utils::execution::execute_single_call;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::account::Call;
    use starknet::{ClassHash, ContractAddress};
    use crate::interface::{
        IPQ_ACCOUNT_ID, IPqAccount, IPqDeployable, MODE_HYBRID, MODE_PQ_ONLY, SCHEME_NONE,
    };
    use crate::proof::{pq_key_proof_hash, stark_key_proof_hash};
    use crate::signature::{
        AccountSigners, is_known_mode, is_known_scheme, is_valid_account_signature,
        is_valid_pq_public_key, verify_pq,
    };

    component!(path: SRC5Component, storage: src5, event: SRC5Event);
    component!(path: SRC9Component, storage: src9, event: SRC9Event);
    component!(path: UpgradeableComponent, storage: upgradeable, event: UpgradeableEvent);

    #[abi(embed_v0)]
    impl SRC5Impl = SRC5Component::SRC5Impl<ContractState>;
    impl SRC5InternalImpl = SRC5Component::InternalImpl<ContractState>;
    #[abi(embed_v0)]
    impl OutsideExecutionV2Impl =
        SRC9Component::OutsideExecutionV2Impl<ContractState>;
    impl OutsideExecutionInternalImpl = SRC9Component::InternalImpl<ContractState>;
    impl UpgradeableInternalImpl = UpgradeableComponent::InternalImpl<ContractState>;

    pub mod Errors {
        pub const INVALID_CALLER: felt252 = 'Account: invalid caller';
        pub const INVALID_TX_VERSION: felt252 = 'Account: invalid tx version';
        pub const INVALID_SIGNATURE: felt252 = 'Account: invalid signature';
        pub const UNAUTHORIZED: felt252 = 'Account: unauthorized';
        pub const UNKNOWN_SCHEME: felt252 = 'PqAccount: unknown scheme';
        pub const UNKNOWN_MODE: felt252 = 'PqAccount: unknown mode';
        pub const INVALID_PQ_KEY: felt252 = 'PqAccount: invalid pq key';
        pub const INVALID_PQ_PROOF: felt252 = 'PqAccount: invalid pq proof';
        pub const INVALID_STARK_KEY: felt252 = 'PqAccount: invalid stark key';
        pub const INVALID_STARK_PROOF: felt252 = 'PqAccount: invalid stark proof';
        pub const ALREADY_INITIALIZED: felt252 = 'PqAccount: already initialized';
        pub const NOT_INITIALIZED: felt252 = 'PqAccount: not initialized';
        pub const WRONG_MODE: felt252 = 'PqAccount: wrong mode';
    }

    #[storage]
    pub struct Storage {
        /// The OpenZeppelin `AccountComponent` slot: the Stark public key, 0 when none.
        pub Account_public_key: felt252,
        pub PqAccount_scheme: u8,
        pub PqAccount_mode: u8,
        pub PqAccount_public_key_len: u32,
        pub PqAccount_public_key: Map<u32, felt252>,
        #[substorage(v0)]
        pub src5: SRC5Component::Storage,
        #[substorage(v0)]
        pub src9: SRC9Component::Storage,
        #[substorage(v0)]
        pub upgradeable: UpgradeableComponent::Storage,
    }

    /// The same Stark-key events as the OpenZeppelin preset, so indexers keep working.
    #[derive(Drop, Debug, PartialEq, starknet::Event)]
    pub struct OwnerAdded {
        #[key]
        pub new_owner_guid: felt252,
    }

    #[derive(Drop, Debug, PartialEq, starknet::Event)]
    pub struct OwnerRemoved {
        #[key]
        pub removed_owner_guid: felt252,
    }

    /// Emitted whenever the post-quantum signer or the mode changes.
    #[derive(Drop, Debug, PartialEq, starknet::Event)]
    pub struct PqSignerSet {
        #[key]
        pub scheme: u8,
        pub mode: u8,
        pub public_key: Span<felt252>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        OwnerAdded: OwnerAdded,
        OwnerRemoved: OwnerRemoved,
        PqSignerSet: PqSignerSet,
        #[flat]
        SRC5Event: SRC5Component::Event,
        #[flat]
        SRC9Event: SRC9Component::Event,
        #[flat]
        UpgradeableEvent: UpgradeableComponent::Event,
    }

    /// Creates a post-quantum account. Hybrid needs a non-zero Stark key; post-quantum only
    /// needs 0. The deploy transaction's own signature proves possession of every key.
    #[constructor]
    fn constructor(
        ref self: ContractState,
        stark_public_key: felt252,
        scheme: u8,
        mode: u8,
        pq_public_key: Array<felt252>,
    ) {
        assert(is_known_scheme(scheme), Errors::UNKNOWN_SCHEME);
        assert(is_known_mode(mode), Errors::UNKNOWN_MODE);
        if mode == MODE_HYBRID {
            assert(stark_public_key.is_non_zero(), Errors::INVALID_STARK_KEY);
        } else {
            assert(stark_public_key.is_zero(), Errors::INVALID_STARK_KEY);
        }
        assert(is_valid_pq_public_key(scheme, pq_public_key.span()), Errors::INVALID_PQ_KEY);
        self.src5.register_interface(oz::ISRC6_ID);
        self.src5.register_interface(IPQ_ACCOUNT_ID);
        self.src9.initializer();
        if stark_public_key.is_non_zero() {
            self.write_stark_key(stark_public_key);
        }
        self.write_pq_signer(scheme, mode, pq_public_key.span());
    }

    #[abi(embed_v0)]
    impl SRC6Impl of oz::ISRC6<ContractState> {
        fn __execute__(self: @ContractState, calls: Array<Call>) {
            let sender = starknet::get_caller_address();
            assert(sender.is_zero(), Errors::INVALID_CALLER);
            assert(is_tx_version_valid(), Errors::INVALID_TX_VERSION);
            for call in calls.span() {
                execute_single_call(call);
            }
        }

        fn __validate__(self: @ContractState, calls: Array<Call>) -> felt252 {
            self.validate_transaction()
        }

        fn is_valid_signature(
            self: @ContractState, hash: felt252, signature: Array<felt252>,
        ) -> felt252 {
            if is_valid_account_signature(self.signers(), hash, signature.span()) {
                starknet::VALIDATED
            } else {
                0
            }
        }
    }

    #[abi(embed_v0)]
    impl SRC6CamelOnlyImpl of oz::ISRC6CamelOnly<ContractState> {
        fn isValidSignature(self: @ContractState, hash: felt252, signature: Array<felt252>) -> felt252 {
            SRC6Impl::is_valid_signature(self, hash, signature)
        }
    }

    #[abi(embed_v0)]
    impl DeclarerImpl of oz::IDeclarer<ContractState> {
        fn __validate_declare__(self: @ContractState, class_hash: felt252) -> felt252 {
            self.validate_transaction()
        }
    }

    #[abi(embed_v0)]
    impl DeployableImpl of IPqDeployable<ContractState> {
        fn __validate_deploy__(
            self: @ContractState,
            class_hash: felt252,
            contract_address_salt: felt252,
            stark_public_key: felt252,
            scheme: u8,
            mode: u8,
            pq_public_key: Array<felt252>,
        ) -> felt252 {
            self.validate_transaction()
        }
    }

    #[abi(embed_v0)]
    impl PublicKeyImpl of oz::IPublicKey<ContractState> {
        fn get_public_key(self: @ContractState) -> felt252 {
            self.Account_public_key.read()
        }

        /// Rotates the Stark key, as in the OpenZeppelin preset: the new key signs the
        /// preset's `accept_ownership` message. Not available in post-quantum-only mode,
        /// where `set_hybrid` adds a Stark key instead.
        fn set_public_key(
            ref self: ContractState, new_public_key: felt252, signature: Span<felt252>,
        ) {
            self.assert_only_self();
            assert(self.PqAccount_mode.read() != MODE_PQ_ONLY, Errors::WRONG_MODE);
            assert(new_public_key.is_non_zero(), Errors::INVALID_STARK_KEY);
            let current = self.Account_public_key.read();
            let message_hash = PoseidonTrait::new()
                .update_with('StarkNet Message')
                .update_with('accept_ownership')
                .update_with(starknet::get_contract_address())
                .update_with(current)
                .finalize();
            assert(
                is_valid_stark_signature(message_hash, new_public_key, signature),
                Errors::INVALID_SIGNATURE,
            );
            self.emit(OwnerRemoved { removed_owner_guid: current });
            self.write_stark_key(new_public_key);
        }
    }

    #[abi(embed_v0)]
    impl PublicKeyCamelImpl of oz::IPublicKeyCamel<ContractState> {
        fn getPublicKey(self: @ContractState) -> felt252 {
            self.Account_public_key.read()
        }

        fn setPublicKey(ref self: ContractState, newPublicKey: felt252, signature: Span<felt252>) {
            PublicKeyImpl::set_public_key(ref self, newPublicKey, signature);
        }
    }

    #[abi(embed_v0)]
    impl UpgradeableImpl of IUpgradeable<ContractState> {
        fn upgrade(ref self: ContractState, new_class_hash: ClassHash) {
            self.assert_only_self();
            self.upgradeable.upgrade(new_class_hash);
        }
    }

    #[abi(embed_v0)]
    impl PqAccountImpl of IPqAccount<ContractState> {
        fn get_pq_scheme(self: @ContractState) -> u8 {
            self.PqAccount_scheme.read()
        }

        fn get_pq_mode(self: @ContractState) -> u8 {
            self.PqAccount_mode.read()
        }

        fn get_pq_public_key(self: @ContractState) -> Array<felt252> {
            self.read_pq_public_key()
        }

        fn initialize_pq(
            ref self: ContractState,
            scheme: u8,
            mode: u8,
            public_key: Array<felt252>,
            proof: Array<felt252>,
        ) {
            self.assert_only_self();
            assert(self.PqAccount_scheme.read() == SCHEME_NONE, Errors::ALREADY_INITIALIZED);
            assert(is_known_mode(mode), Errors::UNKNOWN_MODE);
            if mode == MODE_HYBRID {
                assert(self.Account_public_key.read().is_non_zero(), Errors::INVALID_STARK_KEY);
            }
            self.assert_pq_proof(scheme, public_key.span(), proof.span());
            self.src5.register_interface(IPQ_ACCOUNT_ID);
            if mode == MODE_PQ_ONLY {
                self.remove_stark_key();
            }
            self.write_pq_signer(scheme, mode, public_key.span());
        }

        fn set_pq_signer(
            ref self: ContractState, scheme: u8, public_key: Array<felt252>, proof: Array<felt252>,
        ) {
            self.assert_only_self();
            assert(self.PqAccount_scheme.read() != SCHEME_NONE, Errors::NOT_INITIALIZED);
            self.assert_pq_proof(scheme, public_key.span(), proof.span());
            self.write_pq_signer(scheme, self.PqAccount_mode.read(), public_key.span());
        }

        fn set_pq_only(ref self: ContractState) {
            self.assert_only_self();
            assert(self.PqAccount_scheme.read() != SCHEME_NONE, Errors::NOT_INITIALIZED);
            assert(self.PqAccount_mode.read() == MODE_HYBRID, Errors::WRONG_MODE);
            self.remove_stark_key();
            let scheme = self.PqAccount_scheme.read();
            self.PqAccount_mode.write(MODE_PQ_ONLY);
            let public_key = self.read_pq_public_key();
            self.emit(PqSignerSet { scheme, mode: MODE_PQ_ONLY, public_key: public_key.span() });
        }

        fn set_hybrid(ref self: ContractState, stark_public_key: felt252, proof: Array<felt252>) {
            self.assert_only_self();
            assert(self.PqAccount_scheme.read() != SCHEME_NONE, Errors::NOT_INITIALIZED);
            assert(self.PqAccount_mode.read() == MODE_PQ_ONLY, Errors::WRONG_MODE);
            assert(stark_public_key.is_non_zero(), Errors::INVALID_STARK_KEY);
            let message = stark_key_proof_hash(
                starknet::get_tx_info().unbox().chain_id,
                starknet::get_contract_address(),
                stark_public_key,
            );
            assert(
                is_valid_stark_signature(message, stark_public_key, proof.span()),
                Errors::INVALID_STARK_PROOF,
            );
            self.write_stark_key(stark_public_key);
            let scheme = self.PqAccount_scheme.read();
            self.PqAccount_mode.write(MODE_HYBRID);
            let public_key = self.read_pq_public_key();
            self.emit(PqSignerSet { scheme, mode: MODE_HYBRID, public_key: public_key.span() });
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn assert_only_self(self: @ContractState) {
            let caller: ContractAddress = starknet::get_caller_address();
            assert(caller == starknet::get_contract_address(), Errors::UNAUTHORIZED);
        }

        fn signers(self: @ContractState) -> AccountSigners {
            AccountSigners {
                stark_public_key: self.Account_public_key.read(),
                scheme: self.PqAccount_scheme.read(),
                mode: self.PqAccount_mode.read(),
                pq_public_key: self.read_pq_public_key().span(),
            }
        }

        fn validate_transaction(self: @ContractState) -> felt252 {
            let tx_info = starknet::get_tx_info().unbox();
            assert(
                is_valid_account_signature(
                    self.signers(), tx_info.transaction_hash, tx_info.signature,
                ),
                Errors::INVALID_SIGNATURE,
            );
            starknet::VALIDATED
        }

        /// Checks that `proof` is a signature by `public_key` over the proof-of-possession
        /// message for this account and chain, after checking the key is well formed.
        fn assert_pq_proof(
            self: @ContractState, scheme: u8, public_key: Span<felt252>, proof: Span<felt252>,
        ) {
            assert(is_known_scheme(scheme), Errors::UNKNOWN_SCHEME);
            assert(is_valid_pq_public_key(scheme, public_key), Errors::INVALID_PQ_KEY);
            let message = pq_key_proof_hash(
                starknet::get_tx_info().unbox().chain_id,
                starknet::get_contract_address(),
                scheme,
                public_key,
            );
            assert(verify_pq(scheme, message, public_key, proof), Errors::INVALID_PQ_PROOF);
        }

        fn read_pq_public_key(self: @ContractState) -> Array<felt252> {
            let len = self.PqAccount_public_key_len.read();
            let mut public_key = array![];
            let mut i = 0;
            while i != len {
                public_key.append(self.PqAccount_public_key.read(i));
                i += 1;
            }
            public_key
        }

        /// Stores the post-quantum signer, zeroing any tail left by a longer previous key.
        fn write_pq_signer(ref self: ContractState, scheme: u8, mode: u8, public_key: Span<felt252>) {
            let previous_len = self.PqAccount_public_key_len.read();
            let len = public_key.len();
            let mut i = 0;
            while i != len {
                self.PqAccount_public_key.write(i, *public_key.at(i));
                i += 1;
            }
            while i < previous_len {
                self.PqAccount_public_key.write(i, 0);
                i += 1;
            }
            self.PqAccount_public_key_len.write(len);
            self.PqAccount_scheme.write(scheme);
            self.PqAccount_mode.write(mode);
            self.emit(PqSignerSet { scheme, mode, public_key });
        }

        fn write_stark_key(ref self: ContractState, public_key: felt252) {
            self.Account_public_key.write(public_key);
            self.emit(OwnerAdded { new_owner_guid: public_key });
        }

        fn remove_stark_key(ref self: ContractState) {
            let current = self.Account_public_key.read();
            if current.is_non_zero() {
                self.Account_public_key.write(0);
                self.emit(OwnerRemoved { removed_owner_guid: current });
            }
        }
    }
}
