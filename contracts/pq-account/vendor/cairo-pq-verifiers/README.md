# Vendored: OpenZeppelin cairo-pq-verifiers

Source: https://github.com/OpenZeppelin/cairo-pq-verifiers at commit
`bece5c07eeea5784e570c01108ec000d2d04ae40` (MIT, see `LICENSE`).

Kept: the crates `bench_interface`, `ntt` and `falcon_512` (Falcon-512, standard SHAKE-256
hash-to-point, hint verifier), and `scripts/gen_falcon_fixture.py`, whose helpers
`contracts/pq-account/scripts/gen_account_fixtures.py` imports. Every Cairo and Python source
file is byte-identical to upstream.

Local change: each crate's `Scarb.toml` sets `authors` inline instead of inheriting
`authors` and `scarb-version` from the upstream workspace, so the crates build as members of
`contracts/pq-account`.

To check: hash every file here with `git hash-object` and compare with the upstream tree at that
commit; only the three `Scarb.toml` files should differ.
