package org.bramble.wallet.ui.wallet

import androidx.navigation3.runtime.NavKey

/**
 * The wallet's Navigation 3 keys: [Dock] at the root, then the flow screens pushed over it without
 * the dock. A key holds only a screen identity and public ids (token addresses or tracked ids),
 * never a secret, typed input or a plan (T10). The stack lives in memory in `AppViewModel` and is
 * never serialized, so it survives a configuration change and a process death returns to Home.
 */
sealed interface WalletKey : NavKey {
    /** The dock frame: header, the selected tab, the floating dock and the accounts sheet. */
    data object Dock : WalletKey

    /** The receive address and QR code. */
    data object Receive : WalletKey

    /** The send journey, opening on [token] (its address); null opens on STRK. */
    data class Send(
        val token: String?,
    ) : WalletKey

    /** The swap journey, selling [token] (its tracked id); null opens on ETH → STRK. */
    data class Swap(
        val token: String?,
    ) : WalletKey

    /** Account names, receipts, and groups. */
    data object ManageAccounts : WalletKey

    /** The network picker. */
    data object Network : WalletKey

    /** Appearance and display-currency preferences. */
    data object Appearance : WalletKey

    /** Biometric unlock and the auto-lock policy. */
    data object Security : WalletKey

    /** The passphrase-gated recovery-phrase reveal. */
    data object Reveal : WalletKey

    /** Removing the wallet from this device. */
    data object Remove : WalletKey

    /** Saved contacts. */
    data object AddressBook : WalletKey

    /** Shared (multisig) accounts. */
    data object SharedAccounts : WalletKey

    /** The Ready Multisig gateway. */
    data object ReadyMultisig : WalletKey

    /**
     * The privacy journey: the preparing wait, then the core's blocker. Token detail hands it
     * [token] (its address) to shield, or with [unshield] to spend; null shields STRK.
     */
    data class Privacy(
        val token: String? = null,
        val unshield: Boolean = false,
    ) : WalletKey

    /** The standalone Deploy account flow, from Settings' "This account" row. */
    data object Deploy : WalletKey

    /** "Unlock private transactions", from Settings' "This account" (the extension's `privacy-unlock.ts`). */
    data object PrivacyUnlock : WalletKey

    /** The tracked token [id]'s detail: price, balance, private balance and contract. */
    data class TokenDetail(
        val id: String,
    ) : WalletKey

    /** Every tracked token with Show/Hide, and the add and discover tasks. */
    data object Tokens : WalletKey

    /** Add a token by its contract address. */
    data object AddToken : WalletKey

    /** Scan the token registry for held tokens. */
    data object DiscoverTokens : WalletKey

    /** The allowance manager and its revoke, from Settings' "Token allowances" row. */
    data object Allowances : WalletKey

    /** Settings › Connected sites (wallet-core A9). */
    data object ConnectedSites : WalletKey

    /** Settings › Shadow accounts: the active account's recorded STRK20 shadow scopes. */
    data object ShadowAccounts : WalletKey

    /** Staking (M21), offered only where the core's policy allows it. */
    data object Staking : WalletKey

    /** The NFT gallery and its detail and send screens. */
    data object Nfts : WalletKey

    /** The in-app browser. */
    data object Browser : WalletKey
}
