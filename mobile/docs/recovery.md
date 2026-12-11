# Read-only flag and second-factor recovery (audit A14) — mobile design

Home shows the extension's read-only flag (`readOnlyNotice`, `recovery-view.ts`) under the total and
its one action: removing a Braavos 2FA signer or a Ready guardian with the phrase
(`RecoveryNotice.{swift,kt}`, `RecoveryFlowModel.{swift,kt}`; copy generated into
`RecoveryCopy.generated.*` by `scripts/mobile-assets/recovery-copy.ts`).

- **Verdict.** `core.accountSignability` (`account_signability.rs`), read on the first endpoint that
  proves the chain beside the deployment read. Advisory and fail-open, as the extension's; the send
  plan keeps its fail-closed checks. Cleared on lock and account or network switch. A read-only
  account greys Send and Swap (Shield too, except an undeployed Braavos account, which reads "Not
  deployed"); the greyed Shield tile is labelled `shell.tile.shieldReadOnly`. The pre-fix Ready notice drops "Move funds". A Ledger account gets no action.
- **Step**, from the latest verdict only: guardian at `ready` → `GuardianComplete`, other guardian
  states → `GuardianStart`, 2FA → `TwoFactor`. `core.prepareRecovery` refuses the wrong family
  before any plan (`recoveryRefusalMessage`); the plan refuses a step the chain no longer agrees with.
- **Confirm.** The plan runs to `.review`; the panel states `recoveryReview()` with `maxFee` as
  `formatFri`. A failed review shows the refusal's sentence or the send flow's failure text. Confirm
  submits once, never retried, and outlives Home (the action is held by the store); the confirmation
  disarms after 60 s, on Cancel, and Home drops it on account, network or verdict change or leaving.
- **Tested** (`RecoveryNotice*`, and `RecoveryFlowModelTests` / instrumented `RecoveryFlowTest` on
  `extension-account-recovery.jsonl`): every flag branch, copy, instant (clamped), fee, review
  wording, arming, refusals, expiry, the drop, and one refused write (Android: also with its caller cancelled mid-write). The Home
  wiring itself has no UI test.
