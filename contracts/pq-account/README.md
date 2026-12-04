# Bramble post-quantum account

> [!WARNING]
> **Not for mainnet funds yet.** SLH-DSA with BLAKE2s is a non-standard instantiation that has
> had no cryptographic review, and neither the account nor the verifiers have been audited.
> Sepolia only until both are done (#1141).

A Starknet account class whose transactions need a post-quantum signature, either together with
the Stark ECDSA signature (hybrid, the default) or on its own (post-quantum only).

| Scheme id | Scheme | Public key | Signature |
|---|---|---|---|
| 1 | SLH-DSA-128s with BLAKE2s (hash-based, default) | 2 felts | 491 felts |
| 2 | Falcon-512, standard SHAKE-256 hash-to-point (lattice) | 29 felts | 60 felts (hint encoding) |

Account signature: `[1 (format version), scheme, r, s (hybrid only), ...pq_signature]`. Before a
post-quantum key is set the class accepts a plain `[r, s]`, exactly like OpenZeppelin's
`AccountUpgradeable`.

## Two ways in

- **Create:** deploy with constructor `(stark_public_key, scheme, mode, pq_public_key)`.
  `__validate_deploy__` checks the deploy signature against every key, so a key the owner does
  not hold cannot be deployed.
- **Upgrade in place:** an OpenZeppelin `AccountUpgradeable` 3.0 account sends one multicall,
  `upgrade(this class)` then `initialize_pq(scheme, mode, key, proof)`. The address, balances,
  approvals and Stark key stay. `proof` is a signature by the new key over
  `poseidon('bramble.pq.accept_pq_key.v1', chain_id, account, scheme, len, ...key)`.

Key rotation, scheme change (`set_pq_signer`) and mode switches (`set_pq_only`, `set_hybrid`)
are self-calls, so they need every signer the account currently requires, and each new key
proves possession first. New schemes ship as new class versions through `upgrade`.

Interfaces: SNIP-6 (`is_valid_signature`, `isValidSignature`), SRC5, SNIP-9 outside execution v2,
`__validate_declare__`, `IPqAccount` (SRC5 id in `crates/account/src/interface.cairo`).

## Validation cost

L2 gas for one `__validate__`, against the 100M cap (`test_gas`):

| | Hybrid | Post-quantum only |
|---|---:|---:|
| SLH-DSA-BLAKE2s-128s (costliest of 300 sampled signatures) | 31,692,497 | 31,661,512 |
| Falcon-512 | 47,030,501 | 46,999,516 |

## Build and test

Scarb 2.22.0 and Starknet Foundry 0.64.1. The class compiles to Sierra 1.10.0 against the
audited libfunc list.

```bash
scarb build -p bramble_pq_account
snforge test -p bramble_pq_account          # account
snforge test -p bramble_slh_dsa_blake2s_128s # SLH-DSA verifier
snforge test -p pqbench_falcon_512           # Falcon-512 verifier
```

Compiling the account tests needs about 7 GB of memory.

## Layout

- `crates/account` — the account contract and its tests.
- `crates/slh_dsa_blake2s_128s` — the SLH-DSA-BLAKE2s-128s verifier (see its README).
- `vendor/cairo-pq-verifiers` — OpenZeppelin's Falcon-512 verifier, pinned (see its README).
- `scripts/` — the Python SLH-DSA reference and the fixture generators. The two `fixtures.cairo`
  files are generated; regenerate rather than edit them.
