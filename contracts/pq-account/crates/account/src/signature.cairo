//! Signature format and verification for the Bramble post-quantum account.
//!
//! Before a post-quantum key is set (`SCHEME_NONE`) the account accepts exactly what
//! OpenZeppelin's `AccountUpgradeable` accepts: `[r, s]` over the Stark key. Afterwards every
//! signature is `[SIGNATURE_FORMAT_VERSION, scheme, (r, s if hybrid), ...pq_signature]`,
//! and the version, scheme and shape must match what the account stores; anything else is
//! rejected rather than interpreted another way.

use bramble_slh_dsa_blake2s_128s::SlhDsaBlake2s128sVerifier;
use openzeppelin_account::utils::is_valid_stark_signature;
use oz_falcon::falcon_512::Falcon512ShakeVerifier;
use crate::interface::{
    MODE_HYBRID, MODE_PQ_ONLY, SCHEME_FALCON_512, SCHEME_NONE, SCHEME_SLH_DSA_BLAKE2S_128S,
    SIGNATURE_FORMAT_VERSION,
};

/// SLH-DSA-BLAKE2s-128s public key felts (`PK.seed || PK.root`).
pub const SLH_PUBLIC_KEY_FELTS: u32 = 2;
/// Falcon-512 public key felts (packed NTT-domain `h`).
pub const FALCON_PUBLIC_KEY_FELTS: u32 = 29;
/// Felts before the post-quantum signature: version and scheme.
const HEADER_FELTS: u32 = 2;
/// Felts of the Stark ECDSA signature `[r, s]`.
const STARK_SIGNATURE_FELTS: u32 = 2;

/// The signers an account currently requires, as stored.
#[derive(Copy, Drop)]
pub struct AccountSigners {
    pub stark_public_key: felt252,
    pub scheme: u8,
    pub mode: u8,
    pub pq_public_key: Span<felt252>,
}

/// Whether `scheme` names a post-quantum scheme this class verifies.
pub fn is_known_scheme(scheme: u8) -> bool {
    scheme == SCHEME_SLH_DSA_BLAKE2S_128S || scheme == SCHEME_FALCON_512
}

/// Whether `mode` names a post-quantum account mode.
pub fn is_known_mode(mode: u8) -> bool {
    mode == MODE_HYBRID || mode == MODE_PQ_ONLY
}

/// Whether `public_key` has the shape of a key for `scheme`: the exact felt count and, for
/// SLH-DSA, every element below 2^128. A key that verifies nothing would lock the account,
/// so every path that stores one also proves it signs: `initialize_pq` and `set_pq_signer`
/// check a proof of possession, and a fresh deploy fails `__validate_deploy__` (Falcon's
/// verifier rejects non-canonical packing there).
pub fn is_valid_pq_public_key(scheme: u8, public_key: Span<felt252>) -> bool {
    if scheme == SCHEME_SLH_DSA_BLAKE2S_128S {
        if public_key.len() != SLH_PUBLIC_KEY_FELTS {
            return false;
        }
        for felt in public_key {
            let value: Option<u128> = (*felt).try_into();
            if value.is_none() {
                return false;
            }
        }
        true
    } else if scheme == SCHEME_FALCON_512 {
        public_key.len() == FALCON_PUBLIC_KEY_FELTS
    } else {
        false
    }
}

/// Verifies a bare post-quantum signature over `hash`. Unknown schemes never verify.
pub fn verify_pq(
    scheme: u8, hash: felt252, public_key: Span<felt252>, signature: Span<felt252>,
) -> bool {
    if scheme == SCHEME_SLH_DSA_BLAKE2S_128S {
        SlhDsaBlake2s128sVerifier::verify(hash, public_key, signature)
    } else if scheme == SCHEME_FALCON_512 {
        Falcon512ShakeVerifier::verify(hash, public_key, signature)
    } else {
        false
    }
}

/// Verifies an account signature over `hash` against the stored signers. Returns `false`
/// for any malformed, mismatched or invalid signature; never panics on attacker input.
///
/// In hybrid mode the Stark signature is checked first, so a wrong `[r, s]` is rejected
/// before the costly post-quantum verification runs.
pub fn is_valid_account_signature(
    signers: AccountSigners, hash: felt252, signature: Span<felt252>,
) -> bool {
    if signers.scheme == SCHEME_NONE {
        return is_valid_stark_signature(hash, signers.stark_public_key, signature);
    }
    if signature.len() < HEADER_FELTS {
        return false;
    }
    if *signature.at(0) != SIGNATURE_FORMAT_VERSION {
        return false;
    }
    if *signature.at(1) != signers.scheme.into() {
        return false;
    }
    let mut offset = HEADER_FELTS;
    if signers.mode == MODE_HYBRID {
        if signature.len() < HEADER_FELTS + STARK_SIGNATURE_FELTS {
            return false;
        }
        let stark = signature.slice(HEADER_FELTS, STARK_SIGNATURE_FELTS);
        if !is_valid_stark_signature(hash, signers.stark_public_key, stark) {
            return false;
        }
        offset += STARK_SIGNATURE_FELTS;
    } else if signers.mode != MODE_PQ_ONLY {
        return false;
    }
    let pq_signature = signature.slice(offset, signature.len() - offset);
    verify_pq(signers.scheme, hash, signers.pq_public_key, pq_signature)
}
