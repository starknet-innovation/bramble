//! `H_msg` for SLH-DSA-BLAKE2s-128s: the message digest that selects the FORS indices and
//! the hypertree leaf, plus the byte-packing helpers it needs.

use core::blake::{blake2s_compress, blake2s_finalize};
use super::{BLAKE2S_256_IV, Node};

/// Appends the 16 big-endian bytes of `value`.
fn append_u128_be_bytes(value: u128, ref out: Array<u32>) {
    let mut bytes = array![];
    let mut rest = value;
    let mut i = 0;
    while i != 16 {
        let (q, r) = DivRem::div_rem(rest, 0x100_u128.try_into().unwrap());
        bytes.append(r);
        rest = q;
        i += 1;
    }
    let mut j = 16;
    while j != 0 {
        j -= 1;
        out.append((*bytes.at(j)).try_into().unwrap());
    }
}

/// Packs bytes (one per `u32`) into little-endian words, zero-padding the last word.
fn pack_le(mut bytes: Span<u32>, ref out: Array<u32>) {
    while !bytes.is_empty() {
        let mut word = 0;
        let mut shift = 1;
        let mut k = 0;
        while k != 4 {
            if let Some(byte) = bytes.pop_front() {
                word += *byte * shift;
            }
            if k != 3 {
                shift *= 0x100;
            }
            k += 1;
        }
        out.append(word);
    }
}

fn append_node(ref words: Array<u32>, value: Node) {
    words.append(value.w0);
    words.append(value.w1);
    words.append(value.w2);
    words.append(value.w3);
}

/// `H_msg`: MGF1-BLAKE2s-256(R || PK.seed || BLAKE2s(R || PK.seed || PK.root || M'), 30)
/// with `M' = 0x00 || 0x00 || M` (pure interface, empty context). Returns 32 bytes, one per
/// `u32`: the 30-byte digest followed by 2 bytes the caller ignores.
pub(crate) fn h_msg(message_hash: felt252, randomizer: Node, pk_seed: Node, pk_root: Node) -> Array<u32> {
    let message: u256 = message_hash.into();
    let mut m_bytes = array![0, 0];
    append_u128_be_bytes(message.high, ref m_bytes);
    append_u128_be_bytes(message.low, ref m_bytes);

    let mut words = array![];
    append_node(ref words, randomizer);
    append_node(ref words, pk_seed);
    append_node(ref words, pk_root);
    pack_le(m_bytes.span(), ref words);
    while words.len() != 32 {
        words.append(0);
    }
    let mut blocks = words.span();
    let first = *blocks.multi_pop_front::<16>().unwrap();
    let second = *blocks.multi_pop_front::<16>().unwrap();
    let state = blake2s_compress(BoxTrait::new(BLAKE2S_256_IV), 64, first);
    let inner = blake2s_finalize(state, 82, second).unbox();

    let [i0, i1, i2, i3, i4, i5, i6, i7] = inner;
    let first = [
        randomizer.w0, randomizer.w1, randomizer.w2, randomizer.w3, pk_seed.w0, pk_seed.w1,
        pk_seed.w2, pk_seed.w3, i0, i1, i2, i3, i4, i5, i6, i7,
    ];
    let state = blake2s_compress(BoxTrait::new(BLAKE2S_256_IV), 64, BoxTrait::new(first));
    // MGF1 counter 0 as four zero bytes; one output block covers the 30-byte digest.
    let second = [0_u32, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let digest = blake2s_finalize(state, 68, BoxTrait::new(second)).unbox();

    let mut out = array![];
    let two8: NonZero<u32> = 0x100_u32.try_into().unwrap();
    let mut words = digest.span();
    while let Some(word) = words.pop_front() {
        let (rest, b0) = DivRem::div_rem(*word, two8);
        let (rest, b1) = DivRem::div_rem(rest, two8);
        let (b3, b2) = DivRem::div_rem(rest, two8);
        out.append(b0);
        out.append(b1);
        out.append(b2);
        out.append(b3);
    }
    out
}
