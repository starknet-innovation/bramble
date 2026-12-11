# Multisig transactions on mobile (M18)

Status: implemented on `mobile/m18-multisig-tx` (2026-11-25), on wallet-core `v0.10.0` (X1,
wallet-core #111, its settle, #115, and sync import, #167). The card's fee update, delete, pasted
signature, decoded signer change and Ledger co-signing (#990) landed on
`mobile/multisig-intent-actions` (2026-12-02), on `v0.12.0`. Scope: propose, co-sign, submit and change signers for a
saved, deployed Argent (Ready) Multisig 0.2 account, plus importing a co-signer's package. Setup,
deployment and the relay are `nostr-multisig.md`.

## 1. Who does what

The core owns every judgement. It builds the call from a named request (a transfer or a
`ConfigChange`), reviews it (`MultisigCallReview.summary`, the extension's `reviewArgentMultisigCalls`
text), freezes the invoke, stores the intent, signs the frozen hash inside itself by vault record,
and refuses anything stale. The apps move bytes and draw screens. No key, signature or calldata is
built in app code.

| Step | Core export | App code |
| --- | --- | --- |
| List | `refresh_activity(multisig_id, hash)` per submitted intent, then `multisig_intents(multisig_id)` (settles first) | `intents(of:)`, `MultisigTxDriver.settle` / `settleSubmitted` |
| Propose | `MultisigAuthorityRead`, then `propose_multisig_transaction(read, request, tokens, confirm_resend)` → `MultisigProposal` | `propose`, driven by `MultisigTxDriver` / `runPlan` |
| Co-sign | `multisig_intent_read(intent_id, now_ms)`, then `sign_multisig_intent(intent_id, signer_account_id, state)` | `sign` |
| Submit | `multisig_intent_read`, then `submit_multisig_intent(intent_id, state)` → `MultisigSubmission` | `submit` |
| Import | `MultisigStateRead::new(network, address)`, then `import_multisig_intent(package, state, tokens)` | `importIntent` |
| Sync | `coordination_sync_open(plan, tokens)`, then `coordination_sync_import(plan, read)` after driving each `CoordinationSyncStep::Read` until `Done` | `sync` |
| Share securely (A6) | `share_multisig_intent(intent_id, now)` → `NostrPublishPlan` (`relay_urls`, `event_frames`, `accept_frame`, `durable`, `outcome` → `NostrShareOutcome`): one gift wrap per saved co-signer whose Stark key signs the intent | `share`, over `RelayTransport.publish` (iOS) / `publish` and `runPublishRelay` in `coordination/IntentShare.kt` (Android), one `wss` socket per relay, closed once every wrap is durable; `shareResult` (`MultisigTxText` on iOS) reads a partial delivery as an error. Offered while collecting against a fresh read of the signers |
| Card review | `MultisigAuthorityRead` of `MultisigIntent.sender`, then `multisig_intent_review(intent_id, tokens, read)` → `MultisigIntentReview` (wallet-core #146, `v0.9.0`) | `review` |
| Update network fee | `multisig_fee_replacement(intent_id)`, else `propose_multisig_transaction` with `MultisigProposalRequest::Repropose { intent_id }` | `updatedIntent`, `feeReplacement` |
| Delete | `remove_multisig_intent(intent_id)` | `remove` |
| Paste a signature | `multisig_intent_read`, then `import_multisig_signature(intent_id, public_key, r, s, state)` | `importSignature`, `SignatureFragment` |
| Ledger co-sign | `multisig_intent_read`, then `sign_multisig_intent_on_device(intent_id, signer_account_id, state)` → `MultisigDeviceSigning` (`start`, `reply`, `transport_failure`, `retry`) | `signOnDevice`, `MultisigDeviceDriver.run` / `runDeviceSigning` |
| Refresh on open (A8, A20) | `MultisigAuthorityRead`, then `multisig_refresh_read(multisig_id, now_ms)` driven over the endpoints, then `refresh_multisig(read, None, stale)`: takes up the chain's authority, settles stale signed intents, marks open intents on another authority stale; a read no node answered changes nothing | `refreshShared`, run silently when the shared account's home opens; one per account at a time, every failure swallowed |
| Rename (A7) | `rename_multisig(multisig_id, name)`: trimmed, at most `multisig_limits().name_length` UTF-16 units, `None` clears | `renameShared` (trims, sends a blank field as none), from Manage accounts' "Shared accounts" rows |

iOS: `App/CoordinationStore+Transactions.swift`, `Screens/Multisig/MultisigProposeView.swift`
(composer, signers, import), `MultisigIntentView.swift` (the card), `SignerChangeSection.swift`
(signer change, pasted signature), `MultisigTxText.swift` (copy).
Android: `coordination/MultisigTransactions.kt`, `MultisigIntentActions.kt` (update fee, delete,
paste, Ledger), `MultisigTxScreens.kt`, `MultisigIntentCard.kt`, `MultisigIntentSections.kt`,
`MultisigTxText.kt`, `IntentCardText.kt` (stale notes, signer change).

Every chain read is fresh and runs over each bundled endpoint in turn until one answers
(`ChainReads.multisig` / `readState`). A plan's steps go through `RpcEndpoint`, the endpoint binding
`SendDriver` already used and now shares: the first endpoint that proves the chain serves the whole
plan, and the one write is posted once, never retried, never redirected.

## 2. Screens

Copy is the extension's (`i18n/messages/multisig*.ts`, `review-steps-multisig.ts`), byte for byte.

- **Shared account home.** "Send" and "Signers" appear once the record has a current config and
  a local signer. The second tab is "Transactions": "Co-signer updates" as before, then the open
  intents (collecting, ready, stale) under the extension's heading ("Waiting for a signature",
  "Needs attention" or "Transactions needing you"), each row the core's summary with
  "<state> · <signed> of <threshold>", then "Import transaction". The list's rows add " · N open".
- **New transaction.** Token (tracked tokens), "To", "Amount to send", "Review transaction". On
  success: "Transaction ready for multisig review" and the intent's card in place of the form.
- **Signers.** "Currently t of n", the current keys (tap one to remove it), then three proposals:
  add a key ("Approvals after adding"), remove the selected key ("Approvals after removal"), and
  "Change approvals required". Success: "Signer change ready for multisig review".
- **Import transaction.** "Intent package", the extension's import note, "Verify and import".
- **Intent card.** Its label ("Fee-updated transaction" for an open intent whose exact action a
  stale one froze, the extension's `sameAction`; "Out of date" when stale; none otherwise, since
  the page title already says "Reviewed transaction"), the core's summary, each call's summary
  from the core's review, the risk panel (Send's "Risk and recovery": the core's flags, in its
  words), "Cost" ("Maximum network fee" from `FeeAmount.display`, then "Signatures"), one action,
  "Copy transaction package" while collecting or ready, and "Technical details" (hash, sender with
  "Copy sender", class hash with "Copy class hash" (the intent's own `configSnapshot.classHash`,
  read from the package the core wrote), chain ID, nonce, call count, each call's entrypoint,
  contract and calldata, the signer change when there is one, then "Delete saved transaction";
  iOS shows the hash and sender whole, Android shortened). The chain ID is the multisig network's
  (`supportedNetworks`), which the core verifies every endpoint against before it freezes an
  intent. The review is read when the card shows and whenever the intent changes, against a fresh
  authority read of the sender. Until it says the chain's signers still match
  (`hasFreshAuthority`), the card offers neither Sign nor Submit; when they do not, or the review
  cannot be read, the panel ends with "The on-chain signers no longer match this transaction.
  Signing and submission are disabled.", the note reads "The signers changed since this
  transaction was frozen. Signing and submission stay blocked.", and the one action is "Review
  current signers", which opens the multisig's Signers screen, as the extension's card. The card's
  sentences are generated from the extension (`MultisigCopy.generated.*`,
  `scripts/mobile-assets/multisig-copy.ts`).
- **Signer change.** For an intent whose one call changes the signers, the core decodes the
  change against the multisig's stored configuration (`MultisigIntent.change` / `nextConfig`,
  wallet-core #172; `None` once that configuration is no longer the intent's snapshot). The
  technical details then show "Signer authority change": "Threshold · t of n before → t' of n'
  after", "Current signers" (the record's stored keys), "Exact change" ("Add <key>" / "Remove
  <key>", shortened as the extension shortens them, each key copied whole; a replacement removes,
  then adds), "Resulting threshold" and "Resulting signers". The extension's bold repeat of the
  summary is left out: the card's heading already says it.
- **Update network fee.** A stale card's primary action, as the extension's: "Update network fee"
  when fully signed, "Create current transaction" when not, and "Continue fee-updated transaction"
  once `multisig_fee_replacement` finds a stored version. Pressing it opens that version in the
  card, else proposes the stale intent's own stored calls again (`Repropose`; the app names the
  intent, never its calls) and opens the new one ("Fee updated. Ready to review."). A fully signed
  stale card keeps "Try unchanged fee again" beside it. The fee-updated version's note reads
  "The network fee was updated, which created a different transaction hash. Approvals from the
  previous attempt cannot authorize this version. s of n fresh approvals collected."
- **Delete.** "Delete saved transaction" in the technical details, on every card but a submitted
  one; the first press turns it into "Confirm delete" (hint "Tap again to delete"), the second
  deletes, leaves the card and says "Saved transaction deleted". The core refuses while the
  intent's submission is under way and keeps the intent out of later syncs.
- **Paste a signature.** While collecting and the signers match: "Add a co-signer signature",
  "Signature fragment" (`{"publicKey","r","s"}`, exactly those keys, each a string, else "That
  signature isn't valid"), "Verify and add signature". The core checks each felt, the signer's
  membership and the signature over the frozen hash; its refusals read through `describeRefusal`.
  Success: "Signature verified and imported".
- **Ledger co-signer.** When the chosen signer is a Ledger record, "Sign reviewed transaction"
  signs on the device through the "Confirm on your Ledger" sheet every Ledger signature uses
  (iOS `LedgerSigner.shared`, Android `LedgerSigner.shared`): the core builds every APDU, the
  sheet shows the hash the sign APDU carries, and the core verifies the device's signature before
  it stores it. A cancel on the sheet signs nothing and leaves no message.

## 3. Guards (all the core's; the apps only show them)

- **Stale intent.** A sign or submit whose read finds the signer set or the nonce moved is refused
  and the intent stored stale. A stale card offers no signing. It reads "The network refused this
  version: the fee rose above what was signed." for a fee refusal and "This may already have been
  sent by another signer." otherwise ("This private transaction expired. …" for a proof), then the
  extension's note for its action ("Update the network fee and collect n fresh approvals. You can
  retry this version with its existing n approvals if network fees fall.", or "This version is out
  of date — create a new transaction to continue." short of the threshold). A fully signed stale
  intent offers "Try unchanged fee again", the extension's retry of the same version, beside
  "Update network fee", which re-prices it (§2).
- **Resend.** A proposal whose calls match a stale version is refused as `AlreadySent` ("This
  transaction was already sent.") or `ResendUnconfirmed` ("This may already have been sent by
  another signer. Press again to send it anyway."). The control that proposed it then reads "Send
  anyway" and proposes again with `confirm_resend`; the stale card's fee update does the same.
- **Submitted once.** An intent with a broadcast hash is refused if submitted again. One
  submission of an intent runs at a time (the core's claim).

`MultisigTxFailure` has no text in the core, so `MultisigTxText.failure` maps each variant to the
extension's sentence. Send's generated `SendCopy` covers the variants it shares with Send. Every other
refusal is the core's `InvalidInput` reason, shown through `describeRefusal`: the extension's
friendly copy (`FriendlyError`, [friendly-errors.md](friendly-errors.md), generated from
`friendly-error-copy-multisig.ts` and the tables it joins), then redacted. "Invalid Argent multisig
intent package" reads "That package isn't a valid transaction. Ask for a fresh copy."; a reason
the extension has no sentence for keeps its words.

## 4. Activity

A submission files the transaction in the core's activity log under the multisig, and the intent
is stored `Submitted` with its hash ("Submitted to Starknet" on the card). Mobile's Activity tab
lists the active account's rows only, so a multisig's transactions show in its Transactions tab
and in the list's " · N open" count.

**Settling.** Each list read (`intents(of:)` / `intents(multisigId)`) first reads the status of
every submitted intent's transaction through `refresh_activity` for the multisig id (wallet-core
#115, in `v0.8.0`), relayed by `SendDriver` like Activity's observation; the plan never signs. The
core's list read then settles the intent from the updated row: "Submitted to Starknet" becomes
accepted or rejected, and a settled intent can be evicted from the 25-intent store. A refused or
failed read leaves the intent submitted, and the next list reads it again.

## 5. Not in M18

- Advanced contract calls and proposing replace-signer (a decoded replace-signer intent imported
  from a co-signer still shows its change).
- The extension's settled stale outcomes ("Propose again" for a rejected or reverted version): the
  core's `MultisigIntent` carries no stale outcome.

## 6. Tests

- iOS `BrambleTests/MultisigTransactionsTests.swift` and Android `androidTest/MultisigTransactionsTest.kt`
  replay `extension-multisig-transactions.json` through the app's own read and plan code against a
  fake node. The proposal, both co-signatures and the ready package must equal the extension's
  bytes. The submission must return the recorded hash with exactly one write. A moved nonce must
  leave the intent stale, and a repeat proposal must come back `ResendUnconfirmed` and then succeed
  with `confirm_resend`. A submitted intent must become accepted once the node reports its
  transaction accepted, through the app's settle (`MultisigTxDriver.settle` / `settleSubmitted`),
  with no further write.
- iOS `MultisigTransactionsTests` also reads the card's review through the app's authority read:
  the sender is the multisig, the transfer's call is summarised, Sign is offered while the signers
  match and withdrawn with the signers-changed sentence once the fake node's threshold moves, and
  a transfer to the multisig itself raises the core's self-transfer flag in the panel.
- iOS `MultisigIntentActionsTests.swift` (the same fixture): a fee-refused submission leaves the
  intent stale with the fee note, `Repropose` proposes its stored calls at the same nonce once,
  `multisig_fee_replacement` then names that version and the stale card continues it; only a
  stale intent is proposed again; a deleted intent is gone; the extension's own ready-package
  signatures pasted one by one verify, count once and end in the extension's ready package byte
  for byte, while a tampered or malformed fragment is refused; an add-signer proposal decodes
  its change, its lines and the class hash. Android `androidTest/MultisigTransactionsTest.kt`
  repeats these. The fixture already holds every byte these cases need, so its generator is
  unchanged.
- iOS `MultisigLedgerSignTests.swift`: a Ledger-only wallet (LedgerW account 0 from the Speculos
  transcripts) co-signs a 1-of-2 intent through `LedgerSigner`; the sheet shows the intent's hash
  and signer, the core refuses the transcript's signature over another hash and stores nothing,
  a refusal parks and Try again asks for the same hash, and cancel signs nothing. Android
  `test/.../DeviceSigningDriverTest.kt` holds the relay's steps. A real device signature is the
  product owner's hardware pass.
- Android `test/.../MultisigTxTextTest.kt` holds the card's action, note and status for each state,
  the signers-changed rule and panel, the fee-update labels and notes, the signer-change lines,
  plus the failure copy.
- iOS `BrambleUITests/MultisigTransactionsFlowTests.swift` proposes and signs on the stub 1-of-1
  `0x123` (`-BrambleStubNetwork`, which now also answers the nonce, the recorded fee estimate, and
  "hash not found"), sees the intent ready in Transactions, and has a garbage package refused.
  `testPasteRefusedAndDeleteAfterConfirm` has a non-signature fragment refused, sees the class
  hash row, and deletes the intent on the second press. Nothing is submitted.
