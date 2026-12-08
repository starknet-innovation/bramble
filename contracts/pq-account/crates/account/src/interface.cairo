//! Public surface of the Bramble post-quantum account: scheme and mode identifiers, the
//! signature format version, the post-quantum management interface and its SRC5 id.

/// Scheme id stored before any post-quantum key is set. The account then validates exactly
/// like OpenZeppelin's `AccountUpgradeable` (a 2-felt Stark ECDSA signature), which is the
/// state an upgraded account is in until `initialize_pq` runs.
pub const SCHEME_NONE: u8 = 0;
/// SLH-DSA-128s instantiated with BLAKE2s (non-standard, see the verifier crate README).
pub const SCHEME_SLH_DSA_BLAKE2S_128S: u8 = 1;
/// Falcon-512 with the standard SHAKE-256 hash-to-point (hint verifier).
pub const SCHEME_FALCON_512: u8 = 2;

/// Every transaction needs a Stark ECDSA signature AND a post-quantum signature.
pub const MODE_HYBRID: u8 = 1;
/// Every transaction needs only the post-quantum signature; no Stark key is stored.
pub const MODE_PQ_ONLY: u8 = 2;

/// First felt of every post-quantum signature: `[FORMAT_VERSION, scheme, (r, s)?, pq...]`.
pub const SIGNATURE_FORMAT_VERSION: felt252 = 1;

/// SRC5 id of [`IPqAccount`]: the XOR of the `sn_keccak` extended selectors of
///
/// - `get_pq_scheme()->u8`
/// - `get_pq_mode()->u8`
/// - `get_pq_public_key()->Array<felt252>`
/// - `initialize_pq(u8,u8,Array<felt252>,Array<felt252>)->()`
/// - `set_pq_signer(u8,Array<felt252>,Array<felt252>)->()`
/// - `set_pq_only()->()`
/// - `set_hybrid(felt252,Array<felt252>)->()`
///
/// The `src5` test recomputes it from these strings with `selector!`.
pub const IPQ_ACCOUNT_ID: felt252 =
    0x25ddda512a5b9af22c9bb5a780c6fc41f75f31e3f8942ccb7921df37b1ec88b;

/// Post-quantum signer management. Every mutating entrypoint is callable only by the
/// account itself, so it runs inside a transaction (or SNIP-9 outside execution) that was
/// authorised by every signer the account currently requires.
#[starknet::interface]
pub trait IPqAccount<TState> {
    /// Returns the post-quantum scheme id, or `SCHEME_NONE` before one is set.
    fn get_pq_scheme(self: @TState) -> u8;

    /// Returns the account mode (`MODE_HYBRID` or `MODE_PQ_ONLY`), or 0 before a
    /// post-quantum key is set.
    fn get_pq_mode(self: @TState) -> u8;

    /// Returns the post-quantum public key felts (empty before one is set).
    fn get_pq_public_key(self: @TState) -> Array<felt252>;

    /// Sets the first post-quantum signer of an account that has none, typically in the
    /// same multicall that upgraded an OpenZeppelin account to this class. `proof` is a
    /// signature by the new key over [`crate::proof::pq_key_proof_hash`]. In
    /// `MODE_PQ_ONLY` the Stark key is removed.
    fn initialize_pq(
        ref self: TState,
        scheme: u8,
        mode: u8,
        public_key: Array<felt252>,
        proof: Array<felt252>,
    );

    /// Replaces the post-quantum signer (key rotation or scheme change). The mode is kept.
    fn set_pq_signer(ref self: TState, scheme: u8, public_key: Array<felt252>, proof: Array<felt252>);

    /// Switches a hybrid account to post-quantum only and removes its Stark key.
    fn set_pq_only(ref self: TState);

    /// Switches a post-quantum-only account back to hybrid with a new Stark key. `proof` is
    /// a Stark signature `[r, s]` by that key over [`crate::proof::stark_key_proof_hash`].
    fn set_hybrid(ref self: TState, stark_public_key: felt252, proof: Array<felt252>);
}

/// Deploy-account validation for this class's constructor shape.
#[starknet::interface]
pub trait IPqDeployable<TState> {
    /// Validates a deploy-account transaction against the signers the constructor stored.
    fn __validate_deploy__(
        self: @TState,
        class_hash: felt252,
        contract_address_salt: felt252,
        stark_public_key: felt252,
        scheme: u8,
        mode: u8,
        pq_public_key: Array<felt252>,
    ) -> felt252;
}
