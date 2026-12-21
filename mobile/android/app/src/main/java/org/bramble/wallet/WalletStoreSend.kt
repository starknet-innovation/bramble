package org.bramble.wallet

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.bramble.core.ActivityEntry
import org.bramble.core.NetworkInfo
import org.bramble.core.SendException
import org.bramble.core.StepReply
import org.bramble.core.WalletCore
import org.bramble.core.activityObservationPeriodMs
import org.bramble.core.validateRecipient
import org.bramble.wallet.portfolio.gaslessPrices
import org.bramble.wallet.portfolio.rawBalances
import org.bramble.wallet.privacy.refreshPrivacy
import org.bramble.wallet.send.GaslessDriver
import org.bramble.wallet.send.RecipientBook
import org.bramble.wallet.send.SendDriver
import org.bramble.wallet.send.SendFlowModel
import org.bramble.wallet.send.SendHooks
import org.bramble.wallet.send.recipientBook
import org.bramble.wallet.send.updateAmount
import org.bramble.wallet.send.useRecipient

// Balances and Send on [WalletStore], split from WalletStore.kt by behaviour. Main-thread only,
// like the store.

/**
 * A Send journey for the active account, with balances of this view only, opening on
 * [startToken] (a token screen's Send) when this network has it. Null while locked. An undeployed
 * Braavos account is refused by the core's review (`BRAAVOS_DEPLOY_FIRST`), which names the way out.
 */
fun WalletStore.makeSendModel(startToken: String? = null): SendFlowModel? {
    val account = activeRecord ?: return null
    val current = portfolio.rawBalances(networkInfo)
    return SendFlowModel(
        walletCore,
        networkInfo,
        account,
        current,
        SendHooks(
            track = { plans += it },
            notice = { message, success -> showToast(message, positive = success) },
            gaslessPrices = { addresses -> portfolio.gaslessPrices(addresses) },
        ),
        startToken,
        trackedTokens = portfolio.preferences.trustedTokenAddresses(networkInfo.network),
        transport = rpc.transport,
        pricing = portfolio.priceBook to portfolio.currency.value,
        gasless = GaslessDriver(portfolio.transport),
    )
}

/**
 * "Fund from this wallet" (`openFunding`): makes [sourceId] the active account through the account
 * switcher's [select], then opens Send from it to the saved multisig [recipient] on the amount,
 * with the funding minimum [amount] filled in. Send still estimates, reviews and asks to confirm,
 * and the amount stays editable. Null (the caller's "Open funding transfer failed") when the switch
 * fails or does not land; the create flow on screen is left as it is.
 */
suspend fun WalletStore.makeFundingModel(
    sourceId: String,
    recipient: String,
    label: String,
    amount: String?,
): SendFlowModel? =
    switchThenOpen(sourceId, { select(it) }, { activeRecord?.id }) {
        makeSendModel()?.apply {
            useRecipient(recipient, label)
            amount?.let(::updateAmount)
            completesDeployment = true
        }
    }

/**
 * `openFunding`'s order: switch the active account to [sourceId] first, then [open]; null, opening
 * nothing, when [select] throws or the [active] account afterwards is not [sourceId].
 */
internal suspend fun <T> switchThenOpen(
    sourceId: String,
    select: suspend (String) -> Unit,
    active: () -> String?,
    open: () -> T?,
): T? {
    val switched = runCatching { select(sourceId) }.isSuccess && active() == sourceId
    return if (switched) open() else null
}

/**
 * The Send recipient stage's lists on this network (`recipientBook`): the saved contacts as the
 * coordination store last read them, then this network's accounts under their folders, the
 * active one marked current. Contacts are saved zero-padded while account records and
 * `validateRecipient` answer in the core's minimal form, so each contact address is put in that
 * one form first: a typed or pasted address then finds the row it matches, whichever way it was
 * written.
 */
fun WalletStore.sendRecipients(): RecipientBook {
    val contacts = coordination.contacts.value.map { it.copy(address = validateRecipient(it.address) ?: it.address) }
    return recipientBook(visibleRecords, groups, contacts, activeRecord?.id)
}

/**
 * Balances through the portfolio (the one read; a new scope serves saved figures first), then
 * deployment and pending activity ([refreshSendState]), then privacy.
 */
suspend fun WalletStore.refreshBalances(ticket: Long = session.ticket()) {
    val account = activeRecord?.takeIf { session.isCurrent(ticket) } ?: return
    if (portfolio.scope.value?.accountId != account.id) {
        portfolio.load(account, networkInfo)
    } else {
        portfolio.refresh(force = true)
    }
    // Deployment feeds the Deploy account screen and the privacy gates, so it is read before privacy.
    refreshSendState(ticket)
    if (session.isCurrent(ticket) && activeRecord?.id == account.id) {
        refreshPrivacy() // one reading per account record, fed into Home's rows
        observeActivity(ticket)
    }
}

private fun wallNowMs(): ULong = System.currentTimeMillis().toULong()

/**
 * One observation pass over the active account's records, as the extension's
 * `tx-observation.ts` and the iOS `observeActivity`: only records the core says are still observed
 * are read (unresolved ones for an hour, accepted ones awaiting L1 for seven days), each at most
 * once per its tier's period, through the core's status reconciliation (a `refreshActivity` plan,
 * which never signs). Then the core retires records that outlived their hour and hands out the
 * notices owed, each shown once as an error toast, as the side panel does. Runs its core calls on
 * `Dispatchers.Default` without marking the store busy, and drops everything once [ticket] is
 * stale (a lock landed). Beside them, the slow pass's fee backfill (`activityFeeBackfill`, audit
 * A13): settled rows still missing their receipt fee are refreshed the same way, at most once per
 * slow period (their `activityObservationPeriodFor`), so a failed read is retried on a later pass.
 */
suspend fun WalletStore.observeActivity(ticket: Long = session.ticket()) {
    val account = activeRecord ?: return
    val network = networkInfo
    val core = walletCore
    val now = wallNowMs()
    val backfill =
        try {
            withContext(Dispatchers.Default) { core.activityFeeBackfill(account.id, now) }.toSet()
        } catch (ignored: SendException) {
            emptySet() // locked: nothing to backfill
        }
    val due = dueForObservation(activityOrEmpty(core, account.id), backfill, observedAtMs, now)
    for (record in due) {
        if (!session.isCurrent(ticket)) break
        observedAtMs[record.hash] = now
        settleRecord(core, network, account.id, record.hash)
    }
    if (!session.isCurrent(ticket)) return
    portfolio.reloadActivity()
    val notices =
        try {
            withContext(Dispatchers.Default) { core.takeActivityNotices(account.id, wallNowMs()) }
        } catch (ignored: SendException) {
            emptyList()
        }
    // One toast slot: with several owed notices the latest shows; every record keeps its status.
    if (session.isCurrent(ticket)) notices.lastOrNull()?.let { showToast(it) }
}

/** The account's activity from the core's log; empty when locked or the account is unknown. */
private suspend fun activityOrEmpty(
    core: WalletCore,
    accountId: String,
): List<ActivityEntry> =
    try {
        withContext(Dispatchers.Default) { core.activity(accountId) }
    } catch (ignored: SendException) {
        emptyList()
    }

/** Runs one `refreshActivity` plan to its end; a refused step (a lock, an unknown hash) ends it. */
private suspend fun WalletStore.settleRecord(
    core: WalletCore,
    network: NetworkInfo,
    accountId: String,
    hash: String,
) {
    val plan =
        try {
            withContext(Dispatchers.Default) { core.refreshActivity(accountId, hash) }
        } catch (ignored: SendException) {
            return
        }
    plans += plan
    try {
        SendDriver(plan, network, rpc.transport).run(StepReply.Start)
    } catch (ignored: SendException) {
        // The record keeps its status; the next pass reads it again.
    } finally {
        plan.cancel()
        plans -= plan
    }
}

/**
 * Runs [observeActivity] every `activityObservationPeriodMs()` (the fast period, the shortest any
 * record is read at) while the wallet is open: the foreground stand-in for the extension's two
 * observation alarms. Replaces any running ticker; [WalletStore.lock] cancels it.
 */
fun WalletStore.startActivityObservation() {
    observationTicker?.cancel()
    val period = activityObservationPeriodMs().toLong()
    observationTicker =
        appScope.launch {
            while (isActive) {
                delay(period)
                if (route.value == Route.WALLET) observeActivity()
            }
        }
}
