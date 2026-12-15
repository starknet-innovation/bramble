# Mobile STRK20 privacy: writes

Companion to [privacy.md](privacy.md), the read-only design: its STRK20 writes section (§11).

## 11. STRK20 writes (wallet-core `v0.13.0`)

The core exports registration and shield as a `Strk20ProofSession` (`prepare_strk20_registration`,
`prepare_strk20_shield`) whose steps the apps relay, then a terminal review: a `TransferPlan` for a
registration, a `Strk20ShieldPlan` for a shield. `privacy_capabilities()` stays all off in the
core until the journeys and a maintainer-authorized mainnet smoke pass.

**Proof host** (`Strk20ProofDriver.swift`, `Strk20ProofDriver.kt`). It relays `Post`, `Rpc` and
`Wait` until the review, and adds three host guarantees over the core's own checks:

1. A `Post` goes only inside the bundled privacy gateway, the directory of the network's
   discovery URL in `generated/privacy.json` (`…/api/strk20/`): HTTPS, no credentials, query,
   fragment or `..`. Anything else is a transport failure and nothing is sent. A DEBUG discovery
   override (§1.1) moves the gateway with it, so proofs fail closed while one is set.
2. The `Post` body is handled as the read's (§1.1, conditions 2–3): sent unread and unlogged, no
   redirect, wiped once the exchange ends, and abandoned at the step's `deadline_ms` (the core's
   monotonic clock, `HostClock`). An RPC read is judged late rather than cut off; the core refuses
   an answer after its deadline either way.
3. Every RPC step of the flow, the proof's and then the review's send plan, goes to one
   `RpcEndpoint`: the first node that proved the chain (`SendDriver(plan:endpoint:)`).

Cancelling the task, or any refusal, cancels the session, which releases its maturity claim.

Since `v0.13.0` a self-shield asks the sponsor first (a `Post` with purpose `SponsorQuote`). The
host sends it, and the sponsored execute later, only under `/api/sponsored-shield/` on the
gateway's host (`sponsorAllowed` / `strk20SponsorAllowed`: HTTPS, the discovery URL's host on
its default port, no credentials, query, fragment or `..`);
the sponsor route is a sibling of the gateway directory, and neither body carries the viewing key.
The answer goes back through `answer_sponsor_quote` with the wall-clock Unix ms, the only wall
time the flow reads. Any failure, refusal or late answer is the core's self-paid route, decided
before review. The multisig terminal steps (`Held` and `CallSetProved`) end only
`callSet`, the multisig driver (§12); anywhere else they are `Strk20ProofError.Refused`.

**DEBUG capability switch.** `PrivacyWrites` reads `privacy_capabilities()`; a DEBUG build started
with `-BrambleStrk20Writes` (iOS) or the boolean extra `BrambleStrk20Writes` (Android,
`adb shell am start … --ez BrambleStrk20Writes true`) turns every write on (`can_register`,
`can_shield`, `can_send_privately`, `can_unshield`), so the journeys can be exercised before the
core does. Release builds ignore it.

**Offline fixture.** `FixturePrivacyTransport` (iOS, `-BramblePrivacyFixture unregistered|registered`)
and `androidTest/Strk20Node.kt` answer a proof session up to its review: the proving-block and
readiness reads, the pool's key, fee and nonce, outgoing discovery and a scripted prover reply the
core accepts: a placeholder proof whose `proof_facts` bind the pool message at the request's block,
as wallet-core's `strk20_support::scripted_facts` does since `v0.13.0`. Other reads go to the send
fixture node, so the review quotes a fee; every write is refused. `Strk20ProofDriverTests` (iOS)
and `Strk20ProofDriverTest` (Android, instrumented) prepare a real registration with the core
through it; the JVM `Strk20ProofDriverTest` covers the gateway rules and the wipe.


**Activation** (`Strk20Activation.swift` / `.kt`, `ActivationView.swift`, `ActivationScreen.kt`).
While the core's `CAPABILITIES` are off, `privacy_entry` folds both "activate" and "open the
shield send" into `Unsupported`, so the journey tells them apart by the settled reading: an
unregistered account, with `can_register` on, starts activation. Once they are on, it answers
`Activate` or `Shield` itself (since `v0.15.0`, wallet-core #260) and the journey opens that screen. The stages are the extension's
(`privacy-views.ts`): proving (task list, liveness line "{phase} · {elapsed}", Back), the activate
review (outcome, the public-registration panel, Cost: maximum network fee from the send plan's
quote, the pool fee the registration approves (`Review.pool_fee_fri`, since `v0.15.0`) and
"Public account transaction"; Technical details: network, pool, the plan's summary),
working, then Registered or a failure. Only an `ACCEPTED`/`PRECONFIRMED` chain answer is
Registered, and it re-reads the private balances; a pending answer or a lost broadcast is "Status
unknown" with View activity, never a retry.

Leaving cancels the proof session: the proving run is a task the model owns (`begin()` on iOS, the
screen's coroutine scope on Android), and closing the screen cancels it, which cancels the session
and releases its maturity claim, or cancels the plan once one is open. The plan is tracked so a
lock closes it too, and a second Try again tap while a run is in flight starts nothing.

A refusal reads through `FriendlyError` with the extension's copy: the apps map each
`Strk20ProofError` case, nested `Privacy`, `Maturity`, `Send` and `InvalidShieldAmount` included,
to the text the extension's catalog keys on, else the core's `Display` (`Strk20ProofError` has no
message on the Swift side). `Maturity.Stranded` (an earlier write no check can confirm) shows no
Try again, since another attempt is refused the same way; the recovery is the extension's, in
Settings (below).

Tests: `Strk20ActivationTests` (iOS) and `Strk20ActivationTest` (Android, instrumented) run review,
refused broadcast, accepted registration and (iOS) leaving mid-proof against the fixture;
`Strk20RefusalTest` (JVM) and `testRefusalsReadTheExtensionCopy` pin the refusal copy;
`PrivacyFlowTests.testActivationReachesItsReview` drives the iOS UI to the review.

The outcome sentence is the extension's fee-dependent one (`outcomeWithPoolFee` when a pool fee
is approved). There is no activation-specific activity row beyond the plan's summary
("Activated private balances").

**Shield, self-paid** (`Strk20Shield.swift` / `.kt`, `Strk20ShieldView.swift`, `Strk20ShieldScreen.kt`).
Token detail's Shield (with the capability on) hands its token to the journey (`shieldToken` on the
store); the journey opens the shield when the core answers `Unsupported` and either a token was
handed over or the reading is settled registered. A first shield of an unregistered account also
registers: the core sets `activates`, and the review shows the public-registration panel. The
amount is in token units (`prepareStrk20Shield`, recipient nil, so it credits this account). The
proof host relays the session to `ShieldReview`; the model then relays the `Strk20ShieldPlan`'s
`Send` steps on the proof's endpoint and its `Check` steps through `Strk20ProofDriver.check`
(same node, judged at the step deadline). The review reads the core's `Strk20ShieldReview`:
amount, maximum network fee, pool fee (base-10 FRI here, hex in the read), the extension's review
note, the send review's affordability shortfall and risk flags (`TransferReview`), and "Confirm
and shield". Outcomes follow activation's rules: only an accepted answer is "Shield complete" (then
private and public balances re-read); pending or a lost broadcast is Status unknown. A check
refused at Confirm (balances or pool fees changed) reads its refusal, not a lock. Refusals, the
Stranded no-retry rule, leaving mid-proof and the double-tap guard are activation's. Shield plans
are tracked on the store and closed on lock.
Sponsored shield: when the sponsor says yes the session ends at `SponsoredShieldReview`, and the
review is the extension's sponsored one (`sponsoredFeeHtml`): Fee "paid by {sponsor}", Pool fee
and the sponsor's estimated network fee "{amount}, paid by {sponsor}", the activation sentence
when it registers, the note and "Confirm and shield". There is no self-paid fallback after review.
Confirm detaches the plan, then the driver (`sponsored`) relays its check reads on the same node
and posts `Execute` once, and hands the reply back so the core records it. Leaving cannot abort a
confirmed run (iOS: an unowned task; Android: `NonCancellable` from Confirm on), since a cancel
after the core journals the write would orphan it. A hash is Send's pending receipt; a lost
reply is Status unknown with no retry. The plan is not tracked for lock: the core refuses it after
one, and a confirmed write must outlive a lock. Also not built: shielding to another account; and the extension's Send-screen shield mode
(`transferModeFor`) — mobile has a dedicated shield screen, so there is no mode to derive.
Tests: `Strk20ShieldTests` (iOS) and `Strk20ShieldTest` (Android, instrumented) prove a first
shield to its review, refuse a broadcast the fixture rejects, refuse a pool key that is not this
account's (`ForeignShieldRegistration`), refuse a malformed amount, and (iOS) abandon a proof when
the screen leaves;
`PrivacyFlowTests.testAFirstShieldFromTokenDetailReachesItsReview` drives the iOS UI to the
review. A registered account's shield is not covered offline: the fixture now answers the
account's real pool key, but the scripted prover reply is not bound to the reviewed action, so the
core refuses it. The sponsored route is covered by the driver alone (`Strk20ProofDriverTests` /
`Strk20ProofDriverTest`, JVM): the quote and execute go only to the gateway host, the quote is
answered with the wall clock, checks are relayed and the write is posted once. No offline fixture
reaches `SponsoredShieldReview` (the fixture's sponsor answers 404, so shields stay self-paid
there); the sponsored review screens and a live sponsor are unverified.

**Private send and unshield** (`Strk20Spend.swift` / `.kt`, `Strk20SpendView.swift`,
`Strk20SpendScreen.kt`). Token detail's Unshield (with `can_unshield` on) opens the spend on the
store (`spend` on Android, so it survives recreation; the journey model on iOS), and the journey
shows it at once. The form is the extension's
Send with a private source: "Send to" (this account's address to start), a destination switch
("To private balance" needs `can_send_privately`, "To public balance" `can_unshield`), the amount,
then Review. The mode is the extension's `transferModeFor`: only private → this account's own
public balance is an unshield (`prepare_strk20_unshield`, Unshield's copy); a private recipient is
a private send (`prepare_strk20_private_send`, Send's copy). Private → another account's public
balance goes through the unshield entry with Send's copy, as the extension's mode "send" does.

The proof host's `spend` relays the `Strk20SpendSession`: `Proof` steps as above, `BalanceRead`
(the private notes, under the same gateway, wipe and deadline rules), `Price` (a bounded GET via
`PortfolioTransport`; unanswered, the fee stays in STRK) and `RelayQuote`, to the frozen `Review`.
Confirm (`confirm(unix_ms)`) proves the reviewed action and posts `RelayExecute` once: the paymaster
endpoint is inside the gateway, so the same allow-list applies. From Confirm on, the run outlives
the screen: it is the model's own task (iOS) or runs in the store's `appScope` (Android); the model
detaches the session at Confirm and `close()` does nothing while Working, so leaving, a lock or a
rotation never cancels the session or the post. The execute post itself cannot be cancelled (an
unstructured task on iOS, `NonCancellable` on Android), so its reply always reaches the core, which
records the hash and writes the activity row. If a failure ever makes `cancel()` report an
abandoned write, the driver returns `OutcomeUnknown`. iOS also blocks the sheet's swipe-down
while Working. The typed-data relay fails closed in the core;
the apps do not work around it. Confirm is single-use: the stage leaves the review before the run
starts, so a second tap does nothing.

The review shows From (this account, the extension's `review.send.from`), the recipient (Account
for an unshield), the amount, Movement "Private balance →
Public balance" for an unshield, the fee the relay takes ("Fee taken from your private balance",
converted when a price answered, else STRK), the route's visibility sentence (the extension's
`routeDisclosureHtml`, generated into `PrivacyCopy`), the note, Confirm and Back. A relay hash is
Send's pending receipt ("Submitted", View in Activity), never success: the core records a pending
activity row ("Private send" / "Unshield"); the settle poll (below) re-reads the private balance,
and the receipt itself is not watched here.
`OutcomeUnknown` is "Status unknown" with View activity and no retry. Once reviewed, the mode's
words (title, Account/To, note, Confirm) follow the review's `kind` and recipient, not the form.
The model keeps the review, so `fee_reveals_sent_asset` and `expires_at_ms` are at hand; neither
shows a line yet (copy pending), and the core refuses an expired review at Confirm
(`ReviewChanged`). Refusals map through
`FriendlyError` as activation's do, with Stranded's no-retry rule; Ledger and multisig accounts are
refused by the core with the extension's copy.

Gaps the core owns: the spend review carries no pool fee row, no `TransferReview` (so no
shortfall or risk flags: the core refuses insufficient funds before the review instead), no
progress phase, and `fee_reveals_sent_asset` has no extension sentence (the fee row naming its
token is the only signal). Three refusals have no extension line, so the core's sentence shows:
`InsufficientFunds`, `ReviewChanged`, `ProofExpired`.

Tests: `Strk20SpendTests` (iOS) and `Strk20SpendTest` (Android, instrumented) reach the unshield
and private-send reviews against the fixture (the owner's real pool key, a 20 STRK private note,
the paymaster quote), refuse an unregistered sender, and check that Confirm is single-use and a
refused proof never reads as sent; iOS also abandons a spend when the screen leaves before
Confirm. `testLeavingDuringTheRelayWriteStillSettlesIt` / `leavingMidRelaySettles` hold the relay
write open, close the model mid-flight, and check the session is never cancelled and the reply
still settles (a stub session at the driver seam: the offline prover cannot reach a real
`RelayExecute`).
`Strk20RefusalTest` (JVM) and `testRefusalsReadTheExtensionsCopy` pin the copy;
`PrivacyFlowTests.testAnUnshieldFromTokenDetailReachesItsReview` and
`testAPrivateSendReachesItsReview` drive the iOS UI to the review. The relay execute is covered only
by wallet-core's `strk20_private_spend.rs`: the offline prover cannot reach it.

**Settle poll** (`WalletStore.settlePrivacy`, `PrivacySettle.swift` / `PrivacySettle.kt`). The
extension's `privacy-settle-poll.ts` schedule: after an accepted registration, shield or spend the
private balances are re-read at 0.5 s and 1.5 s from the write, then 3 s after each read finishes,
until two minutes from the write (`PrivacySettle.due`, `privacySettleDue`), while the account is
unchanged. The re-read is quiet, as the extension's: no loading state, and a failed read leaves the
last reading. An activation's poll stops once the reading says registered. The handle lives on
`PrivacyModel`, so a lock, an account or network change, or a new write cancels it; an ordinary
refresh does not. iOS skips a tick while the app is inactive; both apps lock on background, which
ends it. Two differences from the extension, until receipts are watched: a relayed write starts the
poll at submission, where the extension waits for its confirmation, so the window can close before
a slow inclusion; and the core has no pending registration reading, so there is no open-ended
`privacy-pending-poll.ts`.

**Unlock private transactions** (`PrivacyUnlockView.swift`, `PrivacyUnlockScreen.kt`). The
extension's `privacy-unlock.ts`: a Settings → This account row, shown when the build offers any
write, opens the body, the "Unlocking does not cancel it" risk callout and the danger "Unlock
anyway". It calls `unlock_strk20_pending_write`, which clears the account's maturity entry (the
pause after an outcome no check can confirm, `Maturity.Stranded`) and reports whether there was
one ("Unlocked. Check Activity before you send again." / "Nothing to unlock."). A live preparation
or send refuses it, and a refusal is a toast through `FriendlyError` ("Private unlock failed" when
the catalog has no line). All copy is the extension's (`settings.privacyUnlock.*`). The failure
screen does not link here, as in the extension.

Tests: `PrivacyUnlockTests` (iOS: the cadence, nothing to unlock on a fresh account, an unknown
account refused) and `PrivacySettleTest` (JVM, the cadence).

**Site requests** (`Browser/DappStrk20*.swift`, `browser/DappStrk20*.kt`). The in-app browser
shows wallet-core's four STRK20 cards instead of declining them: activate private balances
(`mc_strk20Register`), share private balances (`wallet_strk20Balances`, only the tokens the core
scoped; an empty list reads as all tokens), share a shadow account commitment
(`wallet_strk20ShadowAccountCommitment`: scope label, nonce and anonymizer) and a private
transaction (`wallet_strk20InvokeTransaction`, one line per action as the core writes it,
including a `shadow_account_invoke`). Approve calls `approve_strk20`, and the host answers each
`DappStrk20Step` with the one `Strk20ProofDriver` bound to the card's network: reads, proofs,
the registration fee review and send, and the invoke's quote, relay-fee review and execute.
Deny on a review, Leave site, or a new page calls `cancel_strk20`; once a registration send or
an invoke execute is in flight nothing can close the card until it settles. A step for another
network, or a relay outside the gateway, is refused. The core keeps the order (scope before
disclosure); the host does not reorder it.

Gating: a card that needs a write the build does not offer (`privacy_capabilities()` and, in
DEBUG, `BrambleStrk20Writes`) is still declined on arrival: activation needs `canRegister`, a
private transaction `canSendPrivately`. Balances and the commitment are always shown. Ledger and
multisig accounts are refused by the core as before. Two close-only notices use the extension's
words: no anonymizer on this network (a commitment, or a shadow-account invoke, off mainnet) and
the record limit (128 shadow scopes, the account has not recorded this site and label). Close
answers the page with the user-rejected error (113), where the extension uses 114/163. Failure
shows "Couldn't prepare this private request."; an outcome no check can confirm shows the
status-unknown line. Copy is generated from the extension's `strk20ReviewMessages` and
privacy-blocker notices (`scripts/mobile-assets/dapp-copy.ts`).

Tests: `DappStrk20Tests` (iOS: copy, notices, gating, a real-core disclosure through the scripted
privacy service, a failed one, and the scripted host loop: quote, review, relay once, a foreign
relay never posted, deny cancels, a foreign network refused), `DappStrk20CardsTest`,
`DappStrk20DecisionsTest` and `UnshownCardTest` (JVM).

## 12. Argent multisig: private balances (wallet-core `v0.19.0`)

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
(`can_shield`), neither while the reading is unsettled; the gate is §11's `PrivacyWrites`, the
DEBUG switch included. Deposit opens the extension's form: a tracked token, the amount in token
units, and Continue (`prepare_multisig_strk20_shield`, a self-shield: no recipient).

Two rounds, in the order wallet-core's own test runs them
(`privacy/callsets_tests.rs`, `multisig_registration_callset_collects_two_signers_after_restart`):

1. **CallSet.** `prepare_multisig_strk20_registration` / `_shield` (fresh authority read) is
   relayed by `Strk20ProofDriver.callSet` (§11's host rules: gateway-only posts, wiped bodies, one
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
proof the core keeps (a failed or interrupted proposal), unless a live (not stale or rejected)
intent of that kind is stored. The core keeps no link from a CallSet to its intent and a repeat
propose stores a second intent with a different fee and hash, so mobile matches stored intents on
the core's summaries ("Register the multisig viewing key", "Shield into the multisig").
Register and Deposit are hidden while an unsubmitted request of their kind is listed: the core
accepts a second one beside it, but has no way to discard either, and both would spend the same
nonce. A relayed send's `Send` and `Refresh` are §12.3's. Co-owners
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
wallet-core `v0.19.0`'s `refresh_multisig_strk20` covers relay proofs only and nothing marks an
account intent stale with `StaleReason::Proof`: an expired proof window fails at Submit
(`PreparationUnavailable`) and the person registers or deposits again. The stale card already reads
`staleProofExpired` when a core sets it. A request that is never finished keeps its kind's entry
hidden, since v0.19.0 cannot discard a CallSet. The deposit form lists token symbols without their
public balances.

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
also needs the card's action line: a CallSet whose token this network does not bundle reads only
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
   "Nothing to unlock."). A Send refused because an earlier private write of the multisig is
   unresolved shows the unlock body and the same control.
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
appear only when that line renders (a fee in a token the network does not bundle has none), for
the originator and a co-owner alike.

**Public calls (typed-data relay, 4c).** wallet-core `v0.19.0` never asks the relay with public
approvals for a multisig send or unshield, and a quote that answers with typed data
(`invoke_and_apply_action`, or `typed_data` beside `apply_action`) is refused as `InvalidQuote`
before the review: the single-signer's "preparation failed" line through `FriendlyError`. The
originating side of that round exists in neither the extension nor the core; the co-owner invite
card is §12.4's.

**Departures and gaps.** The extension prepares and collects in one step; mobile shows the review
first. A request whose proof expired stays listed (v0.19.0 cannot discard a CallSet) and keeps its
kind's entry hidden; the fresh review is reached from the card's Send or Refresh. The extension's
change-note line ("Keep … in this multisig") has no core fact, so the card does not show it.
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
