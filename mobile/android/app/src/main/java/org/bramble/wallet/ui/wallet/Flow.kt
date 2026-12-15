package org.bramble.wallet.ui.wallet

/** Screens pushed over the shell, without the dock. */
enum class Flow {
    /** The receive address and QR code. */
    RECEIVE,

    /** The send journey. */
    SEND,

    /** The swap journey. */
    SWAP,

    /** Account names, receipts, and groups. */
    MANAGE_ACCOUNTS,

    /** The network picker. */
    NETWORK,

    /** Appearance and display-currency preferences. */
    APPEARANCE,

    /** Biometric unlock and the auto-lock policy. */
    SECURITY,

    /** The passphrase-gated recovery-phrase reveal. */
    REVEAL,

    /** Removing the wallet from this device. */
    REMOVE,

    /** Saved contacts. */
    ADDRESS_BOOK,

    /** Shared (multisig) accounts. */
    SHARED_ACCOUNTS,

    /** The Ready Multisig gateway. */
    READY_MULTISIG,

    /** The privacy journey: the preparing wait, then the core's blocker. */
    PRIVACY,

    /** The standalone Deploy account flow, from Settings' "This account" row. */
    DEPLOY,

    /** "Unlock private transactions", from Settings' "This account" (the extension's `privacy-unlock.ts`). */
    PRIVACY_UNLOCK,

    /** A tracked token's detail: price, balance, private balance and contract. */
    TOKEN_DETAIL,

    /** Every tracked token with Show/Hide, and the add and discover tasks. */
    TOKENS,

    /** Add a token by its contract address. */
    ADD_TOKEN,

    /** Scan the token registry for held tokens. */
    DISCOVER_TOKENS,

    /** The allowance manager and its revoke, from Settings' "Token allowances" row. */
    ALLOWANCES,

    /** Settings › Connected sites (wallet-core A9). */
    CONNECTED_SITES,

    /** Settings › Shadow accounts: the active account's recorded STRK20 shadow scopes. */
    SHADOW_ACCOUNTS,

    /** Staking (M21), offered only where the core's policy allows it. */
    STAKING,

    /** The NFT gallery and its detail and send screens. */
    NFTS,

    /** The in-app browser. */
    BROWSER,
}
