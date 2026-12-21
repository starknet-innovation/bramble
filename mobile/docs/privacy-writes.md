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
`callSet`, the multisig driver ([multisig-privacy.md](multisig-privacy.md) §12); anywhere else they are `Strk20ProofError.Refused`.

**DEBUG capability switch.** The core enforces the STRK20 capabilities at every write entry
(wallet-core #361), so the apps gate on the app core's `strk20_capabilities()`, not the shipped
`privacy_capabilities()`, and screen and core always agree. `PrivacyWrites` holds the app's core
(set once it is opened); a DEBUG build started with `-BrambleStrk20Writes` (iOS) or the boolean
extra `BrambleStrk20Writes` (Android, `adb shell am start … --ez BrambleStrk20Writes true`) calls
`debug_set_privacy_capabilities` on it with every write on (`can_register`, `can_shield`,
`can_send_privately`, `can_unshield`), so the journeys can be exercised before the core ships
them. A release core refuses the call and changes nothing; a test that drives a write on its own
core turns them on the same way.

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
Token detail's Shield (with the capability on) hands its token to the journey (on Android in the
`WalletKey.Privacy` key, read by the entry's `PrivacyJourneyViewModel`); the journey opens the shield when the core answers `Unsupported` and either a token was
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
`Strk20SpendScreen.kt`). Token detail's Unshield (with `can_unshield` on) opens the spend in the
journey (on Android in the privacy entry's `PrivacyJourneyViewModel`, so it survives recreation and
a lock closes it at once; the journey model on iOS), and the journey shows it at once. The form is the extension's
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

Gating: a card that needs a write the build does not offer (the core's `strk20_capabilities()`,
which `BrambleStrk20Writes` turns on in DEBUG) is still declined on arrival: activation needs `canRegister`, a
private transaction `canSendPrivately`. Balances and the commitment are always shown. Ledger and
multisig accounts are refused by the core as before. The core (v0.20.0) holds a shadow request it
can tell will fail on a close-only notice card (`DappCard.strk20Notice`) instead of its review:
no anonymizer on this network (a commitment, or a shadow-account invoke, off mainnet) or the
record limit (the vault would refuse the scope). The apps show the extension's line for it and
Close; Close answers the page with the core's refusal (163, as the extension), expiry with 113. Failure
shows "Couldn't prepare this private request."; an outcome no check can confirm shows the
status-unknown line. Copy is generated from the extension's `strk20ReviewMessages` and
privacy-blocker notices (`scripts/mobile-assets/dapp-copy.ts`).

Tests: `DappStrk20Tests` (iOS: copy, notices, gating, a real-core disclosure through the scripted
privacy service, a failed one, and the scripted host loop: quote, review, relay once, a foreign
relay never posted, deny cancels, a foreign network refused), `DappStrk20CardsTest`,
`DappStrk20DecisionsTest` and `UnshownCardTest` (JVM).

**Shadow accounts** (`Screens/Settings/ShadowAccountsView.swift`,
`privacy/ShadowAccounts.kt`). Settings › Shadow accounts (in "Access & permissions", after Token
allowances) lists the active account's records from `strk20_shadow_scopes`: the vault's
`shadowAccountScopes` for the account, its chain and its current pool, with no network read. Each
row shows the site, its scope label and the recorded nonces (`#1, #2`, base 10). A scope recorded
under another anonymizer (`current == false`) stays listed in muted text with the extension's
"Recorded under another anonymizer" line. The row appears once the account has a record, or while
any STRK20 write is on (the "Unlock private transactions" gate). A failed read shows the
extension's "Couldn't load shadow accounts." line. The origins reveal which sites the person used
privately, so neither screen logs or reports them. Copy is the extension's `privacy.shadow.*`
(`scripts/mobile-assets/dapp-copy.ts`).

Under the title, the extension's reason line says balances are read only on request. Each scope
under the current anonymizer has **Check balances** (`prepare_strk20_shadow_balances` →
`Strk20ShadowBalanceRead`, `ShadowBalances` in `Privacy/Strk20Sweep.swift` and
`privacy/Strk20Sweep.kt`): the host waits each `Read` step's `delayMs`, posts its requests on
the active network's `RpcEndpoint` (a failed one left out) and answers with the replies; the core
builds every body and judges every reply. The first request carries the scope's partial
commitment, so the node can link these addresses, which is why it waits for the tap. The answer
lists each shadow account as `#nonce`, "Not deployed" where it is not, its address, and its tracked
balances or "No tracked tokens", then any recorded nonce the anonymizer cannot list ("Not listable
through the anonymizer: #…"). A refusal is its friendly line. A scope under another anonymizer has
no control.

An account holding a tracked token has **Sweep** while the core can send privately
(`strk20_capabilities().can_send_privately`). It opens `prepare_strk20_shadow_sweep` →
`Strk20ShadowSweep` (`Strk20Sweep`), relayed by `Strk20ProofDriver.sweep` under the private
send's terms: the shadow read and private-balance read on the proof's endpoint, the relay quote and
execute only inside the gateway, the execute posted once where cancellation cannot reach it. The
review shows the extension's four sentences (`strk20Review.shadow.sweep`, `.anonymizer`,
`.settles`, `strk20Review.plan.relay`, generated; the fee in the fee token's own units, or the raw
amount and address for an unknown token), then "Confirm sweep". Leaving before Confirm cancels the
sweep; after it the run outlives the screen, the settle poll and a balance refresh follow the
relay's hash, and an outcome no check can confirm shows the status-unknown line with View activity
(the journal stays active until it settles, or "Unlock private transactions" › "Unlock anyway").
Refusals use `FriendlyError` (the extension's shadow strings: no record, other anonymizer, holds no
tracked token, batch rule, preparation failed). Mainnet only, as the core refuses another
network, a Ledger or a multisig account.

**B1's private-invoke card under a shadow invoke** (wallet-core #364's `Strk20ShadowInvokeReview`,
built in Rust from the validated request, never site text): after the core's action lines it adds
the extension's `shadowInvokeSummaries` sentences, generated as `strk20Shadow*`: "Runs {count}
call(s) through your shadow account #{nonce} for {origin}", the anonymizer, one settlement line per
recipient (own: "Settles … back into private notes"; anyone else: "Settles … into a private note
for 0x…", plus "This shadow account's whole … balance goes to 0x…" under `collect: all`; none:
"Nothing settles back into private notes"), then the control line. An untracked token reads as its
short address, as the extension's `addressLabel`. Departure: the extension shows these sentences
in place of the shadow invoke's own label; mobile keeps the core's action line, which lists the
calls. Tests: `DappStrk20Tests` (iOS) and `DappStrk20CardsTest` (JVM), over wallet-core's own
notice-test batch.

Tests: `ShadowAccountsTests` (iOS: the row's gate, the nonce and other-anonymizer lines, a
commitment approved through a real core over the offline privacy fixture, listed for its account
only), `ShadowSweepTests` (iOS, real core over `extension-strk20-shadow-ops.jsonl` through
`ShadowNode`: the read's requests and listed accounts as the extension's, the list's lines, an
unrecorded scope refused before any read, the review sentences, a sweep to its review, and the
gate, holds-no-tracked-token and outside-the-scan refusals), `ShadowAccountsTest` and
`ShadowSweepTest` (JVM: the gate, the lines and the review sentences against the fixture).

## 12. Argent multisig privacy

Moved to [multisig-privacy.md](multisig-privacy.md).
