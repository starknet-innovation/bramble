# Changelog

All notable changes to Bramble are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Sections are filled in the `chore/release-vX.Y.Z` pull request into `main`
(`bun run changelog`) and consumed as the GitHub Release notes when the release
is cut. Older entries are kept in [CHANGELOG_ARCHIVE_0.10.md](CHANGELOG_ARCHIVE_0.10.md) (v0.10.5–v0.10.6), [CHANGELOG_ARCHIVE_0.9.md](CHANGELOG_ARCHIVE_0.9.md) (v0.9.0–v0.10.4) and [CHANGELOG_ARCHIVE.md](CHANGELOG_ARCHIVE.md) (before v0.9.0).
See DEVELOPMENT.md and RELEASING.md.

## [Unreleased]

## [0.10.13] - Unreleased

A Ledger and reliability release: the side panel no longer hangs looking for
a Ledger, a first-run Ledger import adds every account you pick, and account
search keeps going on a busy network. It also ships Quantum protection
switched off, to be turned on separately.

### Added
- Quantum protection (post-quantum accounts) is in this release but switched
  off: Settings won't show it until it is turned on remotely, announced
  separately. When on, an OpenZeppelin account made by this wallet can be
  upgraded in place, or a new protected account created, to also require a
  hash-based (SLH-DSA) or lattice-based (Falcon-512) signature. Where a
  protection type is chosen, the screen says the account contract hasn't
  finished its security audit (#1142, #1143, #1176, #1179, #1181, #1200,
  #1201).
- Restoring a wallet from its recovery phrase also finds accounts it
  protected, whether or not Quantum protection is on (#1143).

### Changed
- Account search reads protected addresses after the other account types at
  each index, so it is less likely to stop on a rate-limited node, and says
  it can take a minute or two (#1193).

### Fixed
- The side panel no longer stays on "Finding your Ledger" when the browser
  never answers the device lookup; it moves on to Connect within seconds
  (#1135, #1161, #1177).
- On the toolbar popup, a Ledger signature that needs the side panel now says
  so, with the switch, instead of waiting until it times out (#1135, #1154).
- A first-run Ledger import adds every account you pick, not only the first
  few, and the Hardware badge stays visible on a long account name (#1185).
- Private (STRK20) balance and registration reads retry when a node is
  briefly rate-limiting, instead of failing at once (#1130).
- The wallet's key module starts once even when several parts of the wallet
  ask for it at the same time (#1129).

## [0.10.12] - 2026-12-01

A security and fixes release: lookalike spenders are refused, the review
shows addresses in hex, dapps switching to the network you're already on
no longer ask, and each release can be installed from verifiable GitHub
Release zips.

### Added
- Each release publishes the Chrome and Firefox zips on GitHub with build
  attestations, and those bytes can't be replaced once published. Check a
  download with `sha256sum -c`, `gh release verify-asset` and `gh attestation
  verify`, then load it unpacked; the README and user guide have the steps.
  A zip install doesn't update itself and is a separate wallet from the store
  install (#1031).
- starknet-react 5 dapps now list Bramble among injected wallets (#1065).
- Rename a multisig after setup in Settings → Manage accounts → Account
  names. The name stays on this device; clearing it shows "Multisig
  account" again (#1093).

### Changed
- A dapp asking to switch to the network the wallet is already on gets an
  answer without a prompt, so sites that switch before every transaction no
  longer ask twice. A multisig keeps the prompt (#1041, #1046).
- The review and activity show calldata recipients, spenders and contract
  addresses in hex, not long decimal numbers (#1037).
- The README starts with the one-command build for Firefox add-on reviewers
  (#1081, #1082).

### Fixed
- On Firefox, an animated NFT no longer shows a play control that opened an
  empty frame, and an NFT whose only art is an animation shows "Art
  unavailable" (#1071).
- Gasless transactions are no longer refused when a dapp names a call by its
  selector instead of its function name (#1039).

### Security
- An approval whose spender mimics one of your accounts or contacts is
  refused, the same way a lookalike recipient already was. This covers
  token and NFT approvals from dapps, outside execution and multisig.
  Revoking such an approval still works (#1038, #1067).
- In a multisig private (STRK20) transaction, the shared viewing key is
  redacted and restored only in its own slot, so a co-owner can't get it
  shown as a recipient or published on chain (#1073, #1080).
- A service URL ending in an empty `#` is refused. A custom RPC saved that
  way by an earlier version falls back to the built-in one (#1036).

## [0.10.11] - 2026-11-24

A Krusty upgrade that fixes Ready restores, Simplified Chinese, padded
addresses everywhere, a Forgot password? guide, remote kill switches,
multisig private balances that work on Mainnet, and fixes from user reports.

> This release updates how the wallet stores your data. Older versions of
> Bramble can't open it after you unlock this one.

> **Ready accounts restored from a recovery phrase.** For about 1 in 256
> phrases, earlier versions of Bramble derived a different key than Argent X
> and Ready, so the account they restored isn't the user's Ready account.
> Accounts already in your wallet keep working: Bramble signs with the key it
> stored. If one of yours is affected, Home shows a notice with Move funds and
> Back up key. Move its funds or back up its key on this device, because a
> fresh restore of the same phrase on another device won't find that account
> (#956, #962, #968).

### Added
- Simplified Chinese. Settings → Language follows the browser or picks a
  language. Review and signing lines are translated only from reviewed
  references; a line without one shows in English (#930–#946, #996, #997,
  #1011).
- Connected sites lists the accounts each site can see. Disconnect one
  account or the whole site (#972, #987).
- A Forgot password? guide on the unlock screen. It explains that the
  password can't be reset, how to reinstall and restore from your recovery
  phrase, and what the phrase doesn't bring back. Nothing on it resets the
  wallet (#903, #970).
- Bramble checks a signed feature-flag list from `flags.bramble.fi` about every
  30 minutes, without cookies or account details, so a feature that misbehaves
  can be switched off quickly. Features stay off unless they ship on or you
  turn them on in Settings → Experimental features (#953).
- Dapps can ask for privacy-pool registration with the standard STRK20
  `register` action (starknet-specs v0.10.5-rc.0). Registration is always
  approved in the wallet first (#905, #906).

### Changed
- Every address keeps its 64-digit padding on every screen, shortened as
  `0x05e1…f2e4` or shown in full, including review and signing lines, copy
  buttons and QR codes (#884, #912).
- Ready restores from a recovery phrase now find the same account as Argent X
  and Ready (#956, #962).
- With product analytics on, usage reports say whether an account was created
  or imported in Bramble. The account is identified by a hash of its network
  and address, not the address itself (#948, #949).
- Multisig co-signer updates are a compact refresh button with a tooltip;
  Escape hides the tooltip (#952, #971).
- A dapp can ask for up to 56 calls in one transaction, up from 16, as long as
  the review fits on screen. A multisig proposal stays at 16. When the network
  refuses a transaction for a size or fee limit, the wallet shows the node's
  reason (#974, #975).
- Builds use Bun 1.4.4. A release reproduces only with the Bun its source
  pins; see BUILDING.md (#989).

### Fixed
- Older NFTs such as SPOKs show their art; Bramble now reads token URIs stored
  the legacy way (#902).
- A watched NFT whose art can't be shown says "Art unavailable" instead of
  an empty card (#901, #969).
- A transaction the wallet gateway turns away shows as failed with a short
  reason instead of staying pending forever (#910, #961).
- Dapps see Bramble's real version instead of "0.1.0" (#914, #965).
- `wallet_supportedWalletApi` returns a valid API version (#913, #905).
- The Sepolia no-pool notice no longer repeats each time you switch accounts
  (#951, #964).
- Settings rows are no longer hidden behind the bottom navigation, and the
  connection approval's Cancel button no longer stretches on wide windows
  (#950, #904, #958, #960).
- Multisig private balances work on Mainnet. Co-owners can authorize a
  private action, real proofs are stored, and a transfer right after a
  deposit sees the deposit (#826, #988).
- Private-balance requests from a site show what will happen alongside the
  calls, instead of one or the other (#995).
- "Something else is using your Ledger" no longer appears when the only
  thing holding the device is Bramble's own Ledger tab, after closing the
  side panel or pressing Connect then Cancel quickly (#994).
- Activity rows show the network fee again (#1002, #1004).
- Importing a co-signer's completed multisig transaction works when this
  wallet already holds a different signature (#1003, #1005).
- Clicking Connect again on a site whose connection request is still waiting
  opens Bramble's popup again, instead of showing nothing (#973, #1023).

## [0.10.10] - 2026-11-08

Quick fixes from the v0.10.9 review: the validator list on Mainnet, the Home
tab order, NFT art, and clearer review screens.

### Added
- A Show art button on NFTs Bramble found for you. It checks on chain that you
  own the NFT, then loads its art. Bramble doesn't fetch art for an NFT until
  you choose it (#896, #897).

### Changed
- Home tabs read Tokens, Staking, NFTs. Manage tokens is in the Tokens tab's
  menu only; Refresh portfolio stays on every tab (#894).
- The validator list keeps Starkscan's order, most STRK staked first, and Show
  more loads 50 at a time. Sort by is gone: it only sorted the validators
  already loaded (#895).
- Staking reviews confirm with the primary button. Claim, withdraw and
  cancel-unstake reviews hide the row's other controls and add Cancel (#898).
- A multisig approval has one "What will happen" section (#898).
- Settings → Import private key offers "Bramble (recommended)" and "Ready"
  (#898).

### Fixed
- The validator list opens on Mainnet instead of saying Starkscan's list is
  incomplete. Your stakes follow the same rule (#893, #895).
- A staking row can't start another review while a transaction is being
  submitted or its outcome is unknown (#898).
- Multisig private balances show "Loading…" until ready, and "Couldn't load
  private balances. Try again." if the read fails (#898).
- At 320px, multisig review values no longer split mid-identifier, approval
  cards reach the right edge, and Ledger setup steps line up (#898).

## [0.10.9] - 2026-11-08

Staking, NFTs on Home, private balances for Argent multisigs, a first shield
in one transaction, and fixes from user and QA reports.

> This release updates how the wallet stores your data. Older versions of
> Bramble can't open it after you unlock this one.

### Added
- Stake STRK and BTC on Mainnet. Pick a validator from the list or paste its
  address, then stake, add stake, claim rewards, unstake, cancel an unstake and
  withdraw. Home has a Staking tab with your positions, each checked on chain
  (#750, #845, #880).
- NFTs are a Home tab, on by default. Bramble finds your Mainnet ERC-721 NFTs
  through Starkscan and shows each one only after the chain confirms you own
  it. Turn it off in Settings → Appearance & currency (#164, #840, #871).
- An Argent multisig can connect to a site and approve its requests (#824,
  #825), and can hold private balances: co-owners share a viewing key and
  co-sign register, deposit, transfer and withdraw (#827).
- A first shield activates private balances and deposits in one transaction,
  so you pay one pool fee instead of two (#849, #862).
- A first shield can be sponsored through the wallet gateway. When it isn't
  offered, you pay the fee as before (#789, #842, #873).
- An expanded Activity row shows the network fee, network, token contract,
  full address and the value at submission. The CSV export gains the value
  columns (#480, #838, #848).
- A Starknet VIP eligibility notice on Home for accounts worth $10,000 or more,
  decided on this device (#688, #839).

### Changed
- Shadow accounts are on by default on Mainnet: the bundled configuration now
  names the Mainnet shadow-account anonymizer, and an existing Mainnet
  configuration that is still the bundled one picks it up once. A custom
  configuration, an anonymizer you set yourself, or one you cleared is kept
  (#666, #870).
- Wallet screens say "NFT" instead of "collectible" (#881).
- A Ledger sign refusal says it may be a rejection or Blind signing being off,
  since the device reports both the same way (#876, #877).

### Fixed
- Undeployed accounts can approve dapp transactions; the review prices the
  deployment too (#851, #853).
- Private swaps on AVNU open the approval card instead of failing with
  `signing-failed` (#860).
- Sponsored account deployment works with the live gateway instead of always
  falling back to self-paid (#850).
- A wrong passphrase when revealing secrets says "That passphrase is wrong."
  (#834, #835).
- A failed Ledger setup or recovery keeps your network instead of switching it
  (#822, #874).
- A privacy-service outage reads as services down, with the diagnostic kept
  (#837). A node's non-JSON error reply shows the refusal message (#857, #859).
- Labels and values no longer overlap at the narrowest side panel, including
  Settings, multisig review, Manage tokens, screen titles and approval buttons
  (#882, #883). Staking keeps the amount and fee visible during review (#880).

### Security
- `wallet_addStarknetChain` refuses chains the wallet can't use instead of
  answering `added` for a network that never appears (#852, #854).
- CodeQL `security-extended` findings closed (#829), and v0.10.8 review
  follow-ups (#820).

## [0.10.8] - 2026-10-30

Import accounts the recovery phrase can't find, pay network fees in other
tokens on Mainnet, a smoother Home and multisig setup, and fixes from user and
QA reports.

### Added
- Import an account by its address when the recovery phrase can't derive it,
  for example a Ready account with a guardian or a Braavos account with a
  rotated key. Bramble imports it only when the account's live owner key matches
  a key the phrase derives (#781). A Ready account found from a private key can
  be imported the same way (#792).
- Restore a Ready account from its private key at the release it was deployed
  with (#777).
- Recover Xverse accounts, and deploy a funded Xverse account (#763, #780).
- Pay the network fee in another token on Mainnet (#784).
- Account deployment can be sponsored through the wallet gateway. When it
  isn't offered, you pay the fee as before (#768, #806).
- Activity lists outside executions signed for a relay, with their on-chain
  outcome (#766).
- wstETH, xSTRK and xWBTC are curated, so held balances show up (#801).
- Shield says how much STRK it needs and how much to add (#665, #786).

### Changed
- Home fills in while balances load instead of flashing errors (#795, #805).
- Each account is drawn as a bird (#746). The 24h caption and per-row window
  label are gone from the portfolio (#745).
- Private actions are turned off for an account another wallet registered for
  private balances (#755).
- Multisig setup stays on Approval until you check the fee and address,
  "Fund from this wallet" fills in the minimum, the minimum is rounded up, and
  titles wrap instead of being cut off (#807, #810, #811).
- Onboarding previews the account under the name it will get (#811), with UX
  polish for full-tab setup and Ledger (#731). Braavos accounts are listed like
  Ready's, and are found during first-run Ledger setup (#733).
- The wallet remembers deployed accounts instead of re-reading them (#741).

### Fixed
- Approvals open in a popup where the side panel can't show, such as Arc or an
  expired gesture (#690, #707, #787). The wheel scrolls a long request down to
  Approve (#747).
- The side panel no longer scrolls when its content fits, screens stay centred
  on Windows, and the onboarding background reaches the window edges (#759,
  #765, #800, #808).
- The live phishing blocklist loads again (#772, #773, #774).
- A wallet without a recovery phrase can add a regular account (#740, #762).
- Dock labels fit inside their capsule (#785).

### Security
- A gasless send counts as refused only when the wallet gateway itself refuses
  it, so a relay's reply can't make the wallet report "Nothing was submitted"
  for a request that may still execute (#812).
- The privacy maturity store keeps a just-settled write when full, and evicts
  in write order across networks (#729, #802). A malformed relay error on a
  private broadcast is treated as a lost answer (#798).
- Patched node-forge 1.4.2, and high/critical dev-tooling advisories cleared
  (#495, #767, #769, #790).

## [0.10.7] - 2026-10-19

Private sends that recover from a lost relay reply without a browser restart,
the remaining Low findings from the v0.10.6 release audit, and fixes from user
and QA reports.

### Added
- Settings → Unlock private transactions lifts a private-transaction pause on
  purpose, after stating that the earlier transaction could still go through
  (#668).
- When a downloaded update is ready, an idle wallet applies it straight away. A
  wallet in use shows a prompt to restart, and applies the update once nothing
  is in progress (#708).
- Send warns when the recipient is a token contract, where tokens sent are
  usually lost (#713).
- Recovery has a Clear button, confirms a valid phrase, and fills empty account
  groups (#718).
- On Arc, Extension options opens the wallet in a tab (#690).
- Multisig: a stale proposal says why it went stale, names a fee refusal on its
  card, tells a rejected stale version from a reverted one, and offers Propose
  again (#673).

### Changed
- Shielding says upfront that its network fee is paid in public STRK (#665).
- Max on STRK leaves room for the network fee (#720).
- A site's non-pool SNIP-36 proof invoke goes out as an ordinary invoke. Only a
  privacy-pool batch takes the private lane (#692).
- Service endpoints are stored only in their canonical spelling, so an endpoint
  echoed in an error is always redacted in full (#674).
- Docs: upgrades are one-way. The README and support page say how to recover if
  an older build is installed (#670).

### Fixed
- A private transaction whose relay reply was lost no longer needs a browser
  restart, which used to unlock the account without cancelling anything. The
  pause now survives restarts and lifts once Ethereum-finalized chain state
  shows the relayed transaction can no longer apply, which can take hours
  (#668).
- The deploy screen reads fresh deployment status, refuses an account that is
  already deployed by name, and an automatic account deployment is recorded in
  Activity for sends, NFT sends, swaps, revokes, site invokes and declares
  (#712, #719).
- A transaction found reverted only on chain is stored as reverted, not
  accepted (#656).
- A rate-limit refusal from an RPC endpoint stays a rate-limit refusal through
  starknet.js, instead of reading as a generic failure (#660).
- A wrong-passphrase error no longer offers a copy button (#713).
- From the v0.10.6 release audit (Low):
  - a pool-fee refusal before signing reads as not sent, never "status
    unknown" (#679);
  - a balance that was never read shows "—", never 0, on token detail and Swap
    (#680);
  - `wallet_watchAsset` keeps the user's own token record (#682);
  - a site approve whose reply was lost files its allowance under the signed
    hash, so it can be revoked (#678);
  - a multisig submit whose reply was lost shows "status unknown" with the
    signed hash and stays pending in Activity, with no blind resend (#681);
  - old unresolved sends no longer push a send still being watched out of
    Activity storage (#677).

### Maintenance
- The Firefox package is attached to every GitHub Release (#685).
- CI actions bumped together with their security-policy pins (#711).
- Terminal: each Vesu registry check reads at one block (#270).
