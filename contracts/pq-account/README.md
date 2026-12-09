# Bramble post-quantum account

> [!WARNING]
> **Not for mainnet funds yet.** SLH-DSA with BLAKE2s is a non-standard instantiation that has
> had no cryptographic review, and neither the account nor the verifiers have been audited.
> The mainnet declaration is enabled in the wallet configuration. Review and audit are tracked in #1141.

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
| SLH-DSA-BLAKE2s-128s (costliest of 300 sampled signatures) | 31,693,197 | 31,662,212 |
| OZ SHAKE Falcon-512 (reference fixture) | 31,318,200 | 31,287,215 |

Krusty WASM 4.1.0 produced a second Falcon key and signature. Hybrid validation used
31,313,510 L2 gas for that sample in Foundry. These measurements cover the validation call.
The combined Bramble class is declared on [mainnet](https://voyager.online/class/0xa60c75061c9650d7f15e11e1bb687917da5bddf23a36eeddee24b2611d6754) and [Sepolia](https://sepolia.voyager.online/class/0xa60c75061c9650d7f15e11e1bb687917da5bddf23a36eeddee24b2611d6754).

## Security notes

These are in scope for the audit (#1141).

- **Activation happens at the transaction boundary.** The upgrade batch
  `[upgrade, initialize_pq]` is authorised by the account's pre-activation policy (the Stark
  key alone), so any call placed after `initialize_pq` in that same batch is not re-authorised
  by the new post-quantum signer. That gives nothing to an attacker who does not already hold
  the pre-activation key, which can do anything to the account anyway. The wallet must send
  exactly `[upgrade, initialize_pq]` and then check on-chain that the class hash is this class
  and `get_pq_scheme` is the scheme it set.
- **Proofs of possession can be reused, by design.** A proof binds the domain tag, chain,
  account, scheme and key, but carries no nonce or mode. Replaying one only re-adds the same key,
  and every rotation still needs a transaction signed by every current signer.
- **Stark signature malleability is inherited from OpenZeppelin.** `(r, s)` and `(r, -s)` both
  verify. Replay protection relies on the protocol nonce (and SNIP-9 nonces), never on signature
  bytes.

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
- `vendor/oz-shake-verifier` — pinned OpenZeppelin Cairo Contracts SHAKE verifier used by the account.
- `vendor/cairo-pq-verifiers` — benchmark sources and reference fixture generation.
- `scripts/` — the Python SLH-DSA reference and the fixture generators. The two `fixtures.cairo`
  files are generated; regenerate rather than edit them.
