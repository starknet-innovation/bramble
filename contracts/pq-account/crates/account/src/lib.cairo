//! Bramble post-quantum account: an account class whose transactions are authorised by a
//! post-quantum signature (SLH-DSA-BLAKE2s-128s or Falcon-512), alone or together with a
//! Stark ECDSA signature, and which an OpenZeppelin account can upgrade into in place.

pub mod account;
pub mod interface;
pub mod proof;
pub mod signature;
