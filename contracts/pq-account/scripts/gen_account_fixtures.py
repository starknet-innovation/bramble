#!/usr/bin/env python3
"""Generate crates/account/tests/fixtures.cairo: keys and signatures for the account tests.

The tests deploy accounts at fixed addresses on a fixed chain id, so every message the
post-quantum keys must sign (transaction hashes, proof-of-possession hashes, the SNIP-9
outside-execution hash) is known here in advance. Stark ECDSA signatures are made inside
the tests with snforge's key pair helpers.

- SLH-DSA-BLAKE2s-128s signatures come from `slh_dsa_ref.py` (deterministic).
- Falcon-512 signatures use the standard SHAKE-256 hash-to-point and the reference
  ffSampling sampler of github.com/tprest/falcon.py, in the 60-felt hint encoding of
  `Falcon512ShakeVerifier` (packed s1 || salt || packed s1*h). Falcon keygen and signing
  are randomised, so regenerating changes the Falcon values.

Usage:
    python3 -I scripts/gen_account_fixtures.py --falcon-py /path/to/falcon.py-clone
Dependencies (for falcon.py): numpy, pycryptodome.
"""
import argparse
import hashlib
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "vendor/cairo-pq-verifiers/scripts"))
import slh_dsa_ref as ref  # noqa: E402
from gen_falcon_fixture import (  # noqa: E402
    POSEIDON_PRIME, Q, SIG_BOUND_512, centered, pack_512, poseidon_perm, unpack_512,
)

REPO = Path(__file__).resolve().parent.parent
OUT = REPO / "crates/account/tests/fixtures.cairo"

# Must match the constants at the top of the generated file, which the tests use.
CHAIN_ID = int.from_bytes(b"SN_SEPOLIA", "big")
UPGRADE_ACCOUNT = 0xB0B1E
FRESH_ACCOUNT = 0xF7E54
TX_HASH = int.from_bytes(hashlib.sha256(b"bramble pq account test tx").digest(), "big") % 2**251
# Costliest of 300 sampled messages for the SLH key A (crates/slh_dsa_blake2s_128s/tests/worst.cairo).
WORST_TX_HASH = 705607733040121594031952765554288293081996107061139872658393799090773149371

SCHEME_SLH, SCHEME_FALCON = 1, 2
PQ_KEY_PROOF_DOMAIN = int.from_bytes(b"bramble.pq.accept_pq_key.v1", "big")

# SNIP-9 outside execution signed by FRESH_ACCOUNT's keys (no calls).
SNIP9_CALLER = int.from_bytes(b"ANY_CALLER", "big")
SNIP9_NONCE = 0x5E1
SNIP9_AFTER = 0
SNIP9_BEFORE = 2_000_000_000
STARKNET_DOMAIN_TYPE_HASH = 0x1FF2F602E42168014D405A94F75E8A93D640751D71D16311266E140D8B0A210
OUTSIDE_EXECUTION_TYPE_HASH = 0x312B56C05A7965066DDBDA31C016D8D05AFC305071C0CA3CDC2192C3C2F1F0F


def poseidon(*values):
    """`PoseidonTrait::new().update(..)...finalize()`, i.e. `poseidon_hash_span`."""
    xs = [v % POSEIDON_PRIME for v in values] + [1]
    if len(xs) % 2:
        xs.append(0)
    s = (0, 0, 0)
    for i in range(0, len(xs), 2):
        s = poseidon_perm(s[0] + xs[i], s[1] + xs[i + 1], s[2])
    return s[0]


def pq_key_proof_hash(account, scheme, public_key):
    return poseidon(PQ_KEY_PROOF_DOMAIN, CHAIN_ID, account, scheme, len(public_key), *public_key)


def snip9_hash(account):
    domain = poseidon(
        STARKNET_DOMAIN_TYPE_HASH, int.from_bytes(b"Account.execute_from_outside", "big"), 2,
        CHAIN_ID, 1,
    )
    struct = poseidon(
        OUTSIDE_EXECUTION_TYPE_HASH, SNIP9_CALLER, SNIP9_NONCE, SNIP9_AFTER, SNIP9_BEFORE,
        poseidon(),
    )
    return poseidon(int.from_bytes(b"StarkNet Message", "big"), domain, account, struct)


def seed(label):
    return bytes.fromhex(hashlib.sha256(label.encode()).hexdigest()[:32])


def le_felts(data):
    return [int.from_bytes(data[i:i + 16], "little") for i in range(0, len(data), 16)]


class SlhKey:
    def __init__(self, prefix):
        self.slh = ref.Slh(ref.Blake2s())
        self.sk, pk = self.slh.keygen(
            seed(f"{prefix} sk seed"), seed(f"{prefix} sk prf"), seed(f"{prefix} pk seed"),
        )
        self.pk = pk
        self.public_key = le_felts(pk[0] + pk[1])

    def sign(self, message):
        m = message.to_bytes(32, "big")
        sig = self.slh.sign(m, self.sk)
        assert self.slh.verify(m, sig, self.pk)
        return le_felts(sig)


class FalconKey:
    def __init__(self, falcon_py):
        sys.path.insert(0, str(falcon_py))
        import falcon as fpy  # noqa: PLC0415
        from ntt import div_zq, mul_zq, ntt  # noqa: PLC0415

        self.mul_zq, self.ntt = mul_zq, ntt
        self.scheme = fpy.Falcon(512)
        assert self.scheme.param.sig_bound == SIG_BOUND_512
        self.sk, _ = self.scheme.keygen()
        f, g = self.sk[0], self.sk[1]
        self.h = div_zq(g, f)
        self.h_ntt = ntt(self.h)
        self.public_key = pack_512(self.h_ntt)
        assert unpack_512(self.public_key) == self.h_ntt

    def sign(self, message):
        salt = os.urandom(40)
        point = self.scheme.__hash_to_point__(message.to_bytes(32, "little"), salt)
        _, _, _, _, b0_fft, t_fft = self.sk
        while True:
            s = self.scheme.__sample_preimage__(b0_fft, t_fft, point)
            if sum(c * c for c in s[0]) + sum(c * c for c in s[1]) <= SIG_BOUND_512:
                break
        s1 = [c % Q for c in s[1]]
        hint = self.mul_zq(s1, self.h)
        # The exact on-chain checks: hint product in the NTT domain and the centered norm.
        s1_ntt, hint_ntt = self.ntt(s1), self.ntt(hint)
        assert all(s1_ntt[i] * self.h_ntt[i] % Q == hint_ntt[i] for i in range(512))
        norm = sum(
            centered((point[i] - hint[i]) % Q) ** 2 + centered(s1[i]) ** 2 for i in range(512)
        )
        assert norm <= SIG_BOUND_512
        return pack_512(s1) + [
            int.from_bytes(salt[:20], "little"), int.from_bytes(salt[20:], "little"),
        ] + pack_512(hint)


def cairo_fn(name, doc, values):
    body = "\n".join(f"        {hex(v)}," for v in values)
    return f"""
/// {doc}
pub fn {name}() -> Array<felt252> {{
    array![
{body}
    ]
}}
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--falcon-py", type=Path, required=True,
                        help="path to a github.com/tprest/falcon.py clone")
    args = parser.parse_args()

    slh_a = SlhKey("cairo-pq-verifiers SLH-DSA")
    slh_b = SlhKey("bramble pq account test SLH key B")
    print("Falcon keygen (NTRU solve, may take a while)...")
    falcon = FalconKey(args.falcon_py)

    items = [
        ("slh_a_public_key", "SLH-DSA key A (the verifier crate's main fixture key).",
         slh_a.public_key),
        ("slh_b_public_key", "SLH-DSA key B.", slh_b.public_key),
        ("falcon_public_key", "Falcon-512 key (packed NTT-domain h).", falcon.public_key),
        ("slh_a_tx", "SLH key A over `TX_HASH`.", slh_a.sign(TX_HASH)),
        ("slh_b_tx", "SLH key B over `TX_HASH`.", slh_b.sign(TX_HASH)),
        ("falcon_tx", "Falcon key over `TX_HASH`.", falcon.sign(TX_HASH)),
        ("slh_a_worst", "SLH key A over `WORST_TX_HASH` (costliest sampled signature).",
         slh_a.sign(WORST_TX_HASH)),
        ("slh_a_snip9", "SLH key A over the SNIP-9 outside execution of `FRESH_ACCOUNT`.",
         slh_a.sign(snip9_hash(FRESH_ACCOUNT))),
        ("falcon_snip9", "Falcon key over the SNIP-9 outside execution of `FRESH_ACCOUNT`.",
         falcon.sign(snip9_hash(FRESH_ACCOUNT))),
    ]
    for account, account_name in ((UPGRADE_ACCOUNT, "upgrade"), (FRESH_ACCOUNT, "fresh")):
        for key, key_name, scheme in (
            (slh_a, "slh_a", SCHEME_SLH), (slh_b, "slh_b", SCHEME_SLH),
            (falcon, "falcon", SCHEME_FALCON),
        ):
            items.append((
                f"pop_{key_name}_{account_name}",
                f"Proof of possession of {key_name} for `{account_name.upper()}_ACCOUNT`.",
                key.sign(pq_key_proof_hash(account, scheme, key.public_key)),
            ))

    out = f"""//! GENERATED by `scripts/gen_account_fixtures.py` — do not edit by hand.
//!
//! Post-quantum keys and signatures for the account tests. Every message is fixed by the
//! constants below: the tests deploy at these addresses on this chain id.

pub const CHAIN_ID: felt252 = {hex(CHAIN_ID)};
pub const UPGRADE_ACCOUNT: felt252 = {hex(UPGRADE_ACCOUNT)};
pub const FRESH_ACCOUNT: felt252 = {hex(FRESH_ACCOUNT)};
pub const TX_HASH: felt252 = {hex(TX_HASH)};
pub const WORST_TX_HASH: felt252 = {hex(WORST_TX_HASH)};
pub const SNIP9_NONCE: felt252 = {hex(SNIP9_NONCE)};
pub const SNIP9_BEFORE: u64 = {SNIP9_BEFORE};
pub const SNIP9_HASH: felt252 = {hex(snip9_hash(FRESH_ACCOUNT))};
""" + "".join(cairo_fn(*item) for item in items)
    OUT.write_text(out)
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
