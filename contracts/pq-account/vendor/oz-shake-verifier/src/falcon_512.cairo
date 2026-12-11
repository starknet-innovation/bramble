// SPDX-License-Identifier: MIT
pub(crate) const COEFFICIENT_COUNT: u32 = 512;
pub(crate) mod falcon;
pub(crate) mod hashing;
pub(crate) mod ntt;
pub(crate) mod packing;
pub mod verifier;
pub mod verifier_impls;
pub(crate) mod zq;
pub use verifier::Falcon512SignatureVerifier;
pub use verifier_impls::Falcon512ShakeVerifier;
