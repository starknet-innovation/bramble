# Mobile STRK20 privacy: Argent multisig

Companion to [privacy-writes.md](privacy-writes.md), the single-signer STRK20 writes (§11); this
is its multisig section (§12).

## 12. Argent multisig: private balances (wallet-core `v0.20.0`)

A shared account's home ends its Tokens tab with "Private balances", the extension's
`multisig-strk20-key-view.ts` / `-key-ui.ts` (`MultisigStrk20Key.swift` / `.kt`,
`MultisigStrk20Section.swift` / `.kt`). It shows on a network with a pool (`privacy_configured`)
when the build can create the key (`can_register`, so the DEBUG switch above turns it on), or once
this wallet has a key or a conflict mark; a release build never shows an empty section.

- **Key status.** `multisig_strk20_key_status`: Create key while absent; "This wallet holds the
  viewing key." with Share key and Drop key once held; "A co-owner sent a different viewing key.
  This wallet kept its own." with Drop key on a conflict. The note above them is always shown:
  anyone with the viewing key can see all of this multisig's private activity. A failed read is
  "Couldn't load private balances. Try again." with Try again. All copy is the extension's
  (`multisig.strk20.*`, `multisig.sync.keyConflict`, generated into `MultisigSetupCopy`).
- **Authority.** Create, share and the balance read each take a fresh
  `multisig_strk20_authority_read`, driven over the network's endpoints in order until one answers
  (the core refuses one older than two minutes or from another unlock). No endpoint answering is
  the extension's "Argent multisig authority could not be verified" refusal.
- **Share** (`share_multisig_strk20_key`) returns a `NostrPublishPlan`, published by the same
  relay transport as an intent's share (`wss:` only) and counted by `plan.outcome()`; the result
  copy, partial delivery included, is the intent share's, as in the extension. The publish in
  flight is the store's (`publishTask` on iOS, `shareJob` on Android), so a lock cancels it and
  closes its relay sockets, as for an intent share. Its outcome records
  that a co-owner holds the key, which registration later checks.
- **Drop** (`forget_multisig_strk20_key`) asks once in place, as the extension: the first tap shows
  "This wallet forgets the viewing key. Co-owners who have it still can. Press again to drop it.",
  the second forgets it ("This wallet forgot the viewing key.").
- **Balances.** While held, `prepare_multisig_privacy_read` opens the existing `PrivacyReadPlan`
  for the multisig, run by a `PrivacyModel` of its own (`refresh(…, prepare:)`), over the same
  transports and fixtures as the single-signer read; a finished read saves `TokenPreferences`.
  Registered, the read's tokens list with their private amounts. The extension shows these
  amounts only as labels in its action form, which mobile does not have yet.
- **Receiving a co-owner's key** is the coordination sync's (it imports the wrap from a saved
  contact who is a current signer). The section reloads after every "Check for updates".

The key never reaches Swift or Kotlin: they see only its status, and the share's plaintext is
wrapped inside the core. Refusals read through `describeRefusal` (`FriendlyError`).

Tests: `MultisigStrk20KeyTests` (iOS, over a real core on Mainnet, a canned authority node, the
stub relay and the scripted privacy service: create, read, share, drop, a co-owner's sync
receiving the key, an unreachable chain, a lock, the section rules) and `MultisigStrk20KeyTest`
(JVM, the section rules).

### 12.1 Register and deposit (`MultisigStrk20Actions.swift` / `.kt`, `MultisigStrk20ActionsView.swift`, `MultisigStrk20ActionsSection.kt`)

While the key is held, the section adds the extension's action row: **Register** while the
multisig's reading is settled unregistered (`can_register`), **Deposit** once it is registered
(`can_shield`), neither while the reading is unsettled; the gate is [privacy-writes.md](privacy-writes.md) §11's `PrivacyWrites`, the
DEBUG switch included. Deposit opens the extension's form: a tracked token, the amount in token
units, and Continue (`prepare_multisig_strk20_shield`, a self-shield: no recipient).

Two rounds, in the order wallet-core's own test runs them
(`privacy/callsets_tests.rs`, `multisig_registration_callset_collects_two_signers_after_restart`):

1. **CallSet.** `prepare_multisig_strk20_registration` / `_shield` (fresh authority read) is
   relayed by `Strk20ProofDriver.callSet` ([privacy-writes.md](privacy-writes.md) §11's host rules: gateway-only posts, wiped bodies, one
   endpoint) to `Held`; the core has stored the redacted authorization. This wallet signs it at
   once (`sign_multisig_strk20_callset` with its first local signer the core accepts), as the
   extension's `collectFragment` does. Below the threshold the line is "Waiting for co-owners."
   The core refuses while this wallet holds the only copy of the key (the extension's
   `soleKeyCopy`), so the key's Share comes first.
2. **Proof and intent.** At the threshold, `resume_multisig_strk20_callset` is relayed to
   `CallSetProved` (the proof stays in the core, on this device), `propose_multisig_strk20_account`
   is driven like any proposal (`MultisigTxDriver.run` / `runPlan`) to `Proposed`, and the intent's
   card opens; the line is "Sign the transaction." A threshold of one runs both rounds in one tap.

**Cards** (`multisig_strk20_callsets`) list each CallSet with the extension's
`reviewMultisigStrk20Calls` words: "Privacy pool · compile_actions", the account (full width),
the network, and the decoded action ("Register this multisig's private balance", "Deposit 1.5
STRK", …), all from what the digest covers. The words are generated (`reviewStrk20*` in
`MultisigSetupCopy`) by running the extension's `reviewMultisigStrk20Calls` over sentinel values
(`scripts/mobile-assets/multisig-copy.ts`), so neither app restates a review sentence. One control, from the core's `offer`: **Sign** (this
wallet's fragment; "You signed." or "You signed. Waiting for co-owners."), **Share** (the
authorization and its fragments to the saved co-signers, `share_multisig_strk20_callset`, published
and lock-cancelled as the key's share is; "Shared with {count} co-signers." or the partial-share
line), or, on this wallet's own request once signed to its threshold and not submitted,
**Continue**: round 2 before the proof; after it, `propose_multisig_strk20_account` again over the
proof the core keeps (a failed or interrupted proposal), unless the intent it was proposed as
(`proposed_intent_id`, wallet-core #366) is live (not stale or rejected); the core refuses that
repeat too. Register and Deposit are hidden while an unsubmitted request of their kind is listed:
the core accepts a second one beside it, and both would spend the same nonce.

**Discard** (mobile-only; `discard_multisig_strk20_callset`, wallet-core #366) forgets this
device's copy of a CallSet: its authorization, held request and proof. It shows on any card the
relay has not accepted whose proposed intent is not live, as the core allows, and frees the kind's
entry ("Discarded."). A co-owner's copy is untouched. A relayed send's `Send` and `Refresh` are §12.3's. Co-owners
receive authorizations and fragments through the coordination sync, as they receive the key.

**Intent card.** The frozen intent is an ordinary multisig intent (its summary is the core's, e.g.
"Register the multisig viewing key"), so co-owners sign, share and submit it from the existing
card. Only the device holding the proof bytes can submit: elsewhere the core refuses and the card
shows that refusal. Every core reason goes through `FriendlyError`; one it has no sentence for
reads "Couldn't prepare this private action." rather than the core's text. The extension's card shows nothing extra for a proof-bearing intent, nor does
mobile's.

**Departures and gaps.** The extension re-runs Register or Deposit to resume a signed request;
mobile names that **Continue** on the card (the core never resumes from a fresh preparation).
**Known gap (needs a core change):**
wallet-core #366 lets `refresh_multisig_strk20` mark an expired account intent
`Stale { Proof }`, and sets the card's `refresh` for any proved row. Mobile does not call it yet: the
card's Refresh stays a relay's, and an expired proof window still fails at the intent's Submit
(`PreparationUnavailable`); the person discards and registers or deposits again. The stale card
already reads `staleProofExpired` when a core sets it. The deposit form lists token symbols without
their public balances. The form, the cards' amounts and change, and a card's review again all read
the wallet's tracked tokens on the multisig's network (`MultisigStrk20Actions.tokens`), the
extension's `multisigStrk20ReviewScope`; the core's `prepare_multisig_strk20_shield` still accepts
only a bundled token, so a custom token's deposit prepared here is refused by the core; a card for
one that reaches this wallet still names its amount.

Tests: `MultisigStrk20ActionsTests` (iOS, two real cores: a 2-of-2 registration held and signed
here, shared, signed and shared back by the co-owner through their sync, then Continue up to the
prover; a 1-of-2 registration proving in the same tap, whose failed proposal leaves the proof held,
Register hidden, and Continue proposing again without a second proof; the sole-copy refusal; an unbundled deposit
token; the card words, entries and Continue rules; `callSet` against a stub session),
`MultisigStrk20ActionsTest` (JVM, the rules and share copy) and `Strk20ProofDriverTest`
(`callSetEndsAtItsProof`). The offline prover's placeholder proof is not bound to the shared key,
which only the core knows, so the core refuses it: the proof → `propose_multisig_strk20_account` →
intent leg is covered by wallet-core alone.

### 12.2 A co-owner's CallSet (same card)

A co-owner's wallet receives a CallSet authorization through "Check for updates": the core's
coordination sync imports `bramble.multisig.strk20-authorization` only from a saved current
co-signer and only when it reviews against this wallet's copy of the key and the live signer set
(`import_strk20_callset`). The section then reloads, as it does on every open, and the CallSet
appears on the same card as the wallet's own, with the same review lines (decoded from the
restored calls, never the sender's label). The difference is the control, as in the extension:
**Continue** only on a request prepared here (`prepared_here`); on a co-owner's, **Sign** while a
local signer has not signed a collecting round, then **Share** to return the fragment. A ready
authorization stays listed with Share, so the fragment can be returned again (the extension's
"Ready CallSet records stay visible so a co-owner can return the fragment"). The share is
lock-cancelled as in §12.1.

**Gating per kind:** a card's control shows for a register under `can_register`, a deposit under
`can_shield`, a send under `can_send_privately` and an unshield under `can_unshield`; a send's or
unshield's only while the card shows its relay fee (§12.3), which its digest also signs. **Sign**
also needs the card's action line: a CallSet whose token this wallet does not track reads only
the account and network, so it is not offered for signing (the extension's review refuses what does
not decode).

**Ledger:** wallet-core `v0.19.0` signs a CallSet only with a software signer; it never offers
`Sign` to a Ledger account (no device path yet) and refuses one in `sign_multisig_strk20_callset`.
A wallet whose only signer is a Ledger account therefore sees Share, not Sign. The intent card's
Ledger co-sign (#1115) applies once the proof-bearing intent exists.

Tests: the 2-of-2 case in `MultisigStrk20ActionsTests` runs the co-owner's side on a second real
core: sync, Sign, Share, reopen with the ready card still listed, Share again; the originator then
syncs and continues to the prover. `testACardsControlFollowsItsKindsCapability` (iOS) and
`controlFollowsItsKind` / `coOwnerNeverContinues` (JVM)
pin the rules.

### 12.3 Private send and unshield (`MultisigStrk20Actions+Relay.swift`, `MultisigStrk20Relay.kt`)

Once the multisig is registered, the action row adds **Transfer** (`can_send_privately`) and
**Withdraw** (`can_unshield`), each hidden while an unsubmitted request of its kind is listed, as
Register and Deposit are. Both open the extension's form: a tracked token, the amount in token
units, and "To" (an unshield starts on the multisig's own address). Unlike the extension, mobile
reviews before anything is signed, with the single-signer spend's review card (P15 PR 4) and its
words, the control renamed **Sign** because it signs rather than sends.

The core call sequence follows wallet-core `privacy/multisig_spend_tests.rs`
(`a_multisig_spend_holds_its_callset_with_the_frozen_fee`) and `privacy/multisig_relay_tests.rs`
(`a_proved_multisig_spend_is_journaled_relayed_once_and_recorded`,
`a_lost_reply_holds_the_journal_until_unlock_anyway`,
`refresh_keeps_a_fresh_proof_and_forgets_an_expired_one`):

1. **Review.** `prepare_multisig_strk20_private_send` / `_unshield` (fresh authority read) is
   driven by `Strk20ProofDriver.spend` to `Review`: the reads, price and relay quote, the fee
   frozen. A refusal reads the single-signer spend's line (`Strk20Spend.raw` / `rawStrk20Spend`).
2. **CallSet.** Sign calls `confirm_multisig` (once; the review is consumed) and the preparation
   runs §12.1's round with exactly that fee: `Held`, signed here, Share, co-owners sign, Continue
   (`resume_multisig_strk20_callset` → `CallSetProved`). No intent is proposed; the line is "Send
   it when the owners are ready."
3. **Send.** On the proving device the card offers **Send** (`offer == Send`) and **Refresh**
   (`refresh`). Send calls `submit_multisig_strk20_relay` and `Strk20ProofDriver.submit` relays it:
   the window reads on the proving node, then `RelayExecute` posted once, never retried, where
   cancellation does not reach it, so its answer always returns to the core ("Sent {hash}.").
   Leaving the screen does not abandon a Send in flight (iOS skips it in `cancel`; Android posts
   and settles under `NonCancellable`).
4. **Outcome unknown.** A lost answer is the single-signer's "submission indeterminate" line, and
   the section adds the extension's risk ("Unlocking does not cancel it") with **Unlock anyway**
   (`unlock_multisig_strk20_pending_write`: "Unlocked. Check Activity before you send again." or
   "Nothing to unlock."). A Send refused with `Strk20PriorWriteUnresolved` (an earlier write
   that may still land) shows the unlock body and the same control. `Strk20PriorWriteInFlight`
   (a write being prepared or sent now) shows the unlock body without it: unlock refuses that case.
5. **Expired.** Send refused with `ProofExpired`, or Refresh ending in `HeldProofExpired`: the core
   forgot the proof, and mobile reviews the card's own token, amount and recipient again (a fresh
   quote), the review shown in the section. Refresh within the window reads "Send it when the
   owners are ready." A resume the core refuses because the held quote lapsed or the signer set
   changed shows its refusal line; the request is then started again from the form.

**The fee on the card.** Every transfer or withdraw card shows the fee its digest signs, from the
core's `fee_token_address`, `fee_amount` and `fee_recipient`: while collecting, as the extension's
`reviewMultisigStrk20Calls` decodes the fee action ("Withdraw 6 STRK to 0x…", the generated
`reviewStrk20Withdraw`); once proved here, as its `reviewMultisigStrk20Relay` ("Privacy pool ·
apply_actions", the action, "Relay fee 6 STRK", generated as `reviewStrk20RelayTitle` /
`reviewStrk20RelayFee` by `scripts/mobile-assets/multisig-copy.ts`, which also adds the panel's
"Send" as `homeSend` and the form's "To" as `proposeTo`). Sign, Share, Continue, Send and Refresh
appear only when that line renders (a fee in a token this wallet does not track has none), for
the originator and a co-owner alike.

**Public calls (typed-data relay, 4c).** wallet-core `v0.19.0` never asks the relay with public
approvals for a multisig send or unshield, and a quote that answers with typed data
(`invoke_and_apply_action`, or `typed_data` beside `apply_action`) is refused as `InvalidQuote`
before the review: the single-signer's "preparation failed" line through `FriendlyError`. The
originating side of that round exists in neither the extension nor the core; the co-owner invite
card is §12.4's.

**Change.** A transfer or withdraw card adds the extension's "Keep {value} in this multisig" for
each note the CallSet returns to the multisig (`change`, wallet-core #366, decoded from what the
digest covers), after the action and before the fee. A change in a token this network does not
bundle does not decode, and the card is then not offered for signing, as with its action line.

**Departures and gaps.** The extension prepares and collects in one step; mobile shows the review
first. A request whose proof expired stays listed until it is discarded and keeps its kind's entry
hidden; the fresh review is reached from the card's Send or Refresh.
Ledger: as §12.2.

Tests: `MultisigStrk20SpendTests` (iOS: the entries, the card words and gates with and without a
shown fee, Continue only to a relay's proof, token units, `submit` and `refresh` against stub
sessions, a real-core review of a send and an unshield with the multisig's own key and the relay
fee, Sign consuming it, an invalid recipient's line, Send and Refresh refused without a proof,
Unlock anyway with nothing held) and `MultisigStrk20ActionsTest` / `Strk20ProofDriverTest` (JVM:
the same rules, the relay title, units, and the relay loop). Offline, the fixture's discovery does
not satisfy the CallSet compiler, so the held → signed → proved → relayed legs, and a co-owner's
card over a real transfer, are wallet-core's.

### 12.4 A co-owner's relay invite (`MultisigStrk20Actions+Invites.swift`, `MultisigStrk20Invites.kt`)

The co-owner half of the extension's typed-data relay round (`multisig-strk20-relay.ts`, the
relay half of `multisig-strk20-import.ts`; wallet-core `privacy/callsets/relay_round.rs`). A relay
that asks the multisig for public token approvals needs the owners' signatures over the paymaster's
typed data; the wallet that prepared it sends a `kind: "relay"` invite (the typed data, its hash
and the fragments, never the proof). **No wallet originates one yet**: the extension never quotes a
typed relay for a multisig and wallet-core `v0.19.0` refuses such a quote (§12.3). This is
interop only, so a mobile co-owner can answer a future originator.

- **Receiving.** "Check for updates" imports an invite only from a saved current co-signer, bound
  to the live signer set and reviewed against this multisig's address, network, pool and tracked
  tokens (`import_strk20_relay_invite`); the core keeps eight per multisig in
  `strk20-relay-invites.v1.json`, merges distinct verified fragments, and evicts closed windows.
- **Cards.** While the key is held, the section lists `multisig_strk20_relay_invites` after the
  CallSet cards, and draws nothing when there are none. A card is the core's decoded review, shown
  as it comes (the core reproduces the extension's `reviewMultisigStrk20TypedData` words, pinned by
  wallet-core's `typed_relay_parity_tests.rs`): "Token approval", "Account 0x…", "Network …", one
  "Allow the privacy pool to spend {amount} {symbol}" per approval, "Relayer 0x…". An invite that no
  longer binds or decodes, its window closed included, is left off, so a reload drops it.
- **Sign** (`offer == Sign`: a local software signer has not signed and a slot is open) runs
  `sign_multisig_strk20_relay` with each local signer in turn until the core accepts one, as a
  CallSet's Sign does; the core re-reviews and signs the hash it recomputes from the typed data.
  The line is the CallSet's: "You signed. Waiting for co-owners." below the threshold, else "You
  signed."
- **Share** (`share_multisig_strk20_relay`) returns a `NostrPublishPlan`, published and
  lock-cancelled as a CallSet's share is, with the same result copy.
- **Gate:** Sign and Share show under `canShield` (wallet-core #361 maps relay sign and share to
  it), the DEBUG switch included. Refusals read through `FriendlyError`; the core's invite reasons
  have no sentence, so they read "Couldn't prepare this private action.", as the extension's
  `errorLine(…, prepareFailed)`.

Ledger: as §12.2, the core offers Sign only to a software signer.

Tests: `MultisigStrk20InvitesTests` (iOS: a real core with the key held lists no invites and
refuses Sign and Share of an unknown one with the generic line; the gate, the sign line and the
refusal copy) and `MultisigStrk20InvitesTest` (JVM: the same rules). **Not covered here:** a real
invite through a core. Nothing in either app can produce one (no originator, and the recorded
`extension-strk20-typed-relay.jsonl` packages are bound to the fixture's own multisig and clock and
are not gift wraps), so importing, binding, decoding, signing and merging are wallet-core's tests
over those recordings.
