# Android navigation and state

Part of the [Android parity design](android-parity.md), whose section 6.2 lists the threats (T3, T10)
named here.

## The store

- App-level UI state lives in the activity-scoped `AppViewModel`, not the store: the dock `tab`, the
  toast and Unlock's `biometricNotice`. Store actions raise toasts and the notice through
  `WalletStore.events`, an unlimited `Channel` the view model collects, so one raised during
  recreation is not lost. The view model also holds the wallet's back stack and
  registers `session.onEnd`, so every lock resets `tab` to HOME and clears the stack in the same
  frame.
- The store holds wallet data and the session, and no journey's state: the core's account state,
  the deployment and signability verdicts, the portfolio, the privacy reading, coordination, the
  preferences (network, theme), the security mirror, the route, `pendingBackup`, and the session's
  open-plan registry (`plans`, `shieldPlans`). The registry stays here on purpose: every flow
  registers its transfer or shield plan in it, and `lock()` voids them all in the same call, even
  while the flow's ViewModel is still waiting for its entry to leave the composition. A journey's
  own state (a private spend, the recovery flag's action, the NFT gallery) lives in its entry's
  ViewModel (below).
- `lock()`, in one main-thread call: moves the lock epoch on and runs every `session.onEnd`
  listener (`AppViewModel` resets the tab, clears the stack and marks the entry stores for
  clearing; `OnboardingViewModel` resets its stack; the privacy, recovery-flag and NFT ViewModels
  close or drop what they hold), then voids every open plan, closes the Ledger signer, clears the
  deployment and signability verdicts, stops activity observation and the idle timer, resets
  coordination and privacy, wipes `pendingBackup`, the account state and the portfolio, routes to
  LOCKED (ONBOARDING without a vault), and locks the core off the main thread.
- The store and its data sub-stores (`CoreCalls`, `PortfolioStore`, `CoordinationStore`,
  `PrivacyModel`, `FeatureFlagStore`) publish their state as `StateFlow` and import nothing from
  Compose (#1251; `SourceHygieneTest.dataLayerStaysOffCompose`). Each field is a private
  `MutableStateFlow` written synchronously on the main thread, so `lock()` still resets them all in
  its one call; `pendingBackup` is a plain `StateFlow` on the store, never shared through `stateIn`.
  Screens read with `collectAsState()`, and values derived from several flows through the
  `collect…` helpers in `ui/StoreState.kt`; non-Compose code reads `.value`. ViewModels keep
  Compose state.

## Back stacks and journeys

Flow screens (receive, send, network, appearance, reveal, remove, …) are pushed over the shell
without the dock. The shell is a Navigation 3 `NavDisplay` over `AppViewModel.stack`, a
`SnapshotStateList<WalletKey>` with `WalletKey.Dock` (the dock frame) at its root. Keys
(`ui/wallet/WalletKey.kt`) carry only a screen identity and public ids (a token's address or
tracked id). The stack is held in memory only: never `rememberNavBackStack`, never serialized, so it
survives a configuration change, a process death returns to Home, and every lock clears it through
`session.onEnd` in the same frame (T3, T10). `NavDisplay`'s `onBack` pops it, so the system back
gesture is predictive. Each entry gets a ViewModelStore from `AppViewModel.entryStores`
(`rememberViewModelStoreNavEntryDecorator`): a pop clears it, and a lock marks every store for
clearing, so one is dropped as soon as its entry leaves the composition, even when the shell had
already left. The saveable-state decorator holds only what screens save, and no screen uses
`rememberSaveable`. Screens and routes switch with a cut, not a cross-fade, so a locked session's
screens (and their state) leave the composition at once.

Send, Swap and Staking hold their journey in a per-flow ViewModel created in their entry
(`SendViewModel`, `SwapViewModel`, `StakingViewModel`): the typed recipient and amount, the token
or pair, the quote, the stage and the open plan. A configuration change keeps them, and work the
journey started (review, quote, fee retry, a staking Confirm) runs on `viewModelScope`, so it
still reaches its stage. Send and Swap's Confirm keeps running on the store's `appScope`, so a
posted write is never cut off by a pop. Clearing the entry (pop or lock) closes the plan, and a lock
voids it first through `store.plans` (T3). No secret ever goes into a ViewModel: the input is
public, and the core signs by account id. `push` is single-top: a key already on the stack closes
the screens above it, since Navigation 3 refuses two entries with one key.

Three more journeys hold their state in a ViewModel rather than on the store. Each also registers
`session.onEnd`, because a lock only marks a composed entry's store for clearing, so `onCleared`
alone would run a frame after the lock:
- The privacy journey (`PrivacyJourneyViewModel`, in the `WalletKey.Privacy` entry). Token detail
  hands it the token in the key (`Privacy(token, unshield)`: a public address and a flag); the view
  model opens Unshield's private spend once, or keeps the token for the shield. A recreation keeps
  the spend and its typed form; a pop or a lock closes it (a confirmed spend still settles on the
  store's scope). The spend holds the public form and the core's session handle, never the viewing
  key. Since the stack survives recreation, the old `CloseStaleSpend` guard is gone.
- Home's read-only flag (`RecoveryNoticeViewModel`, in the `Dock` entry): the recovery action in
  progress, so a submission outlives a tab switch or a pushed flow. A lock cancels it; its plans
  are in the registry.
- The NFT gallery (`NftGalleryViewModel`, in the `Nfts` entry): the snapshot for one account, so a
  recreation does not read it again. A lock drops it, and the entry's clearing cancels a read.

The app's two other stacks follow the same rules. Onboarding (`ui/onboarding/OnboardingKey.kt`) is
a `NavDisplay` over `OnboardingViewModel.stack`, one view model per route (welcome, resumed
discovery, resumed backup), each seeded with its first step and reset to it by every lock through
`session.onEnd`; it also holds the chosen path and the picked Ledger accounts (public keys). Its
steps still slide and fade. Secrets never enter it: the typed recovery phrase stays in the flow's
composition, and passphrases and backup words in each step's `SecretField`s, so a recreation keeps
the step and empties its fields. An import's passphrase step whose phrase was dropped goes back to
the recovery phrase step instead of importing none. Save phrase asks for the passphrase first when
the words are not in `pendingBackup`. Shared accounts (`coordination/SharedAccountsScreens.kt`) nest
a `NavDisplay` over `MultisigFlow` keys (account and intent ids only) inside the wallet's
`SharedAccounts` and `ReadyMultisig` entries; its stack lives in a `MultisigStackModel` created in
that entry's ViewModelStore, so it survives a recreation and is cleared when the entry pops or the
wallet locks. Back pops the inner stack first.
