package org.bramble.wallet

import kotlinx.coroutines.CancellationException
import org.bramble.core.AccountFamily
import org.bramble.core.LedgerAccountRequest
import org.bramble.core.RpcResponse
import org.bramble.core.ledgerAccountActivityRequests

// Ledger accounts into the vault (P8) on [WalletStore], twin of iOS WalletStore+Ledger.swift: a
// Ledger-only wallet at onboarding, or more Ledger accounts beside the wallet's own. The core
// places every address from the request the picker read. The picker offers OpenZeppelin and
// Argent, which pass no activity proof to the core.

/**
 * Creates a wallet with no recovery phrase from the first of [requests], sealed under
 * [password], then adds the rest; the first stays active. Throws [IllegalArgumentException] for
 * no picks, and the core's refusal (or [SessionEndedException]) when the wallet was not created.
 * Once it exists the wallet counts as created: a later pick that fails to add is shown as an
 * error toast, never thrown, so onboarding moves on and a retry never meets "a wallet exists".
 */
suspend fun WalletStore.createLedgerWallet(
    password: String,
    requests: List<LedgerAccountRequest>,
    transport: RpcTransport = LiveRpcTransport(),
) {
    val first = requests.firstOrNull() ?: throw IllegalArgumentException("no Ledger account picked")
    val ticket = session.ticket()
    val activity = ledgerActivityReplies(requests, transport)
    if (!session.isCurrent(ticket)) throw SessionEndedException()
    var created = false
    val failed =
        try {
            calls.work(ticket) {
                val record = walletCore.createLedgerWallet(password, first, activity.first())
                created = true
                val failed =
                    requests.drop(1).zip(activity.drop(1)).count { (request, replies) ->
                        runCatching { walletCore.addLedgerAccount(request, replies) }.isFailure
                    }
                if (requests.size > 1) runCatching { walletCore.selectAccount(record.id) }
                failed
            }
        } finally {
            if (created) vaultWritten = true
        }
    if (failed > 0) showToast(ledgerNotAdded(failed))
}

/** The toast after onboarding for [count] picks the core refused to add. */
fun ledgerNotAdded(count: Int): String =
    if (count ==
        1
    ) {
        "1 account wasn't added. Add it from Add account."
    } else {
        "$count accounts weren't added. Add them from Add account."
    }

/** Adds the picked Ledger accounts to the unlocked wallet; each add makes its account active. */
suspend fun WalletStore.addLedgerAccounts(
    requests: List<LedgerAccountRequest>,
    transport: RpcTransport = LiveRpcTransport(),
) {
    val ticket = session.ticket()
    val activity = ledgerActivityReplies(requests, transport)
    if (!session.isCurrent(ticket)) throw SessionEndedException()
    // Let accountCall refresh earlier commits before reporting a refusal.
    accountCall { core ->
        runCatching {
            requests.zip(activity).forEach { (request, replies) -> core.addLedgerAccount(request, replies) }
        }
    }.getOrThrow()
    showNotice(if (requests.size == 1) "Account added" else "${requests.size} accounts added")
}

/**
 * Rechecks picked Braavos accounts at the vault boundary, with each account's replies in its
 * own batch. A failed read gives the core no evidence, so it refuses the import.
 */
private suspend fun WalletStore.ledgerActivityReplies(
    requests: List<LedgerAccountRequest>,
    transport: RpcTransport,
): List<List<RpcResponse>> =
    requests.map { request ->
        if (request.family == AccountFamily.BRAAVOS) {
            val reads = ledgerAccountActivityRequests(request)
            val network = endpointNetwork(request.network, walletCore)
            runCatching { transport.send(reads, network) }.getOrElse { failure ->
                if (failure is CancellationException) throw failure
                emptyList()
            }
        } else {
            emptyList()
        }
    }

/**
 * Whether the unlocked wallet has a recovery phrase; a Ledger-only wallet has none and hides what
 * needs one. True when the core cannot say, so a failed read hides nothing.
 */
val WalletStore.hasRecoveryPhrase: Boolean
    get() = runCatching { walletCore.hasRecoveryPhrase() }.getOrDefault(true)

/** Addresses on the selected network, so the picker shows which accounts are already here. */
val WalletStore.heldAddresses: Set<String>
    get() = records.map { it.address }.toSet()
