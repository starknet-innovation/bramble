package org.bramble.wallet

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.bramble.core.ActivityEntry
import org.bramble.core.CoreException
import org.bramble.core.DeploymentState
import org.bramble.core.NetworkInfo
import org.bramble.core.SendException
import org.bramble.core.StepReply
import org.bramble.core.activityNeedsObservation
import org.bramble.core.activityObservationPeriodFor
import org.bramble.core.activityObservationPeriodMs
import org.bramble.wallet.send.DeployFlowModel
import org.bramble.wallet.send.SendDriver
import org.bramble.wallet.send.SponsoredRoute

// Deployment state, the Deploy account flow and pending-activity reconciliation on [WalletStore],
// twin of the iOS `WalletStore+Send.swift`. Main-thread only, like the store.

/**
 * The standalone Deploy account flow for the active account (Settings' "This account"), or null
 * while locked. The core refuses a class it does not deploy, as the extension does. Its plans are
 * tracked so a lock cancels them. The core decides whether the sponsor may pay, from the last STRK
 * read of this same account (null when unread, which offers nothing).
 */
fun WalletStore.makeDeployModel(): DeployFlowModel? {
    val account = activeRecord ?: return null
    val core = walletCore
    val sponsorship =
        SponsoredRoute(
            offer = { plan ->
                val strk = feeBalance.takeIf { portfolio.scope.value?.accountId == account.id }
                val now = System.currentTimeMillis().toULong()
                withContext(Dispatchers.Default) { core.deploySponsorship(plan, strk, now) }
            },
            // The store's own HTTP path (BoundedHttp in the app), as gasless uses: a test's
            // fixture transport answers the sponsor too, so no test reaches the live gateway.
            http = portfolio.transport,
            deployed = {
                if (activeRecord?.id == account.id) refreshSendState()
                activeRecord?.id == account.id && deployment.value == DeploymentState.DEPLOYED
            },
        )
    return DeployFlowModel(
        core,
        networkInfo,
        account,
        rpc.transport,
        track = { plans += it },
        sponsorship = sponsorship,
    )
}

/**
 * The deployment of the saved multisig [multisigId], signed by the local record [deployerId] and
 * paid for from the multisig's own address; null while locked or when that record is gone. The
 * core refuses a deployer outside the reviewed signer set. Its plans are tracked like a send's.
 */
fun WalletStore.makeMultisigDeployModel(
    multisigId: String,
    deployerId: String,
): DeployFlowModel? {
    val deployer = records.firstOrNull { it.id == deployerId } ?: return null
    val core = walletCore
    // No sponsorship: the sponsor deploys only the account's own Deploy screen.
    return DeployFlowModel(
        core,
        networkInfo,
        deployer,
        rpc.transport,
        track = { plans += it },
        preparePlan = {
            try {
                withContext(Dispatchers.Default) { core.prepareMultisigDeployment(multisigId, deployerId) }
            } catch (ignored: CoreException) {
                // Locked, gone, or a deployer the core refuses: nothing was prepared.
                null
            }
        },
    )
}

/**
 * Refreshes [WalletStore.deployment] (for the Deploy account screen and the privacy gates), and
 * settles pending activity records through the core's status reconciliation (`refreshActivity`:
 * never signs; repeated not-found answers mark a record rejected). Only records the core says are
 * still observed are read, each at most once per observation period, as the extension's
 * `tx-observation.ts`. A result that lands after a lock or an account switch is dropped.
 */
suspend fun WalletStore.refreshSendState(ticket: Long = session.ticket()) {
    val account = activeRecord ?: return
    val network = networkInfo
    val judged = rpc.deploymentState(account.address, network)
    if (session.isCurrent(ticket) && activeRecord?.id == account.id) {
        mutableDeployment.value = judged
        refreshSignability(account, network, ticket)
        settlePendingActivity(account.id, network, ticket)
    }
}

/** Reads each observed, due record of [accountId] once, then re-reads the activity list. */
private suspend fun WalletStore.settlePendingActivity(
    accountId: String,
    network: NetworkInfo,
    ticket: Long,
) {
    portfolio.reloadActivity()
    val now = System.currentTimeMillis().toULong()
    val period = activityObservationPeriodMs()
    val due =
        portfolio.activityView.value
            ?.entries
            .orEmpty()
            .filter { record ->
                val last = observedAtMs[record.hash]
                activityNeedsObservation(record, now) && (last == null || now - last >= period)
            }
    for (record in due) {
        if (!session.isCurrent(ticket)) break
        observedAtMs[record.hash] = now
        reconcile(accountId, record.hash, network)
    }
    portfolio.reloadActivity()
}

/** Runs the core's read-only status plan for one recorded [hash]; the store cancels it on lock. */
private suspend fun WalletStore.reconcile(
    accountId: String,
    hash: String,
    network: NetworkInfo,
) {
    val plan =
        try {
            withContext(Dispatchers.Default) { walletCore.refreshActivity(accountId, hash) }
        } catch (ignored: SendException) {
            // Locked, or a record the core no longer holds: nothing to reconcile.
            null
        } ?: return
    plans += plan
    try {
        SendDriver(plan, network, rpc.transport).run(StepReply.Start)
    } catch (ignored: SendException) {
        // Closed by a lock mid-read: the record keeps its status until the next refresh.
    } finally {
        plans -= plan
    }
}

/**
 * The records one observation pass reads: those the core still observes and those it names for the
 * fee backfill ([backfill]), each once, and each at most once per its period since [observedAtMs].
 * [observed] and [periodFor] are the core's; tests pass their own, the JVM having no core.
 */
internal fun dueForObservation(
    records: List<ActivityEntry>,
    backfill: Set<String>,
    observedAtMs: Map<String, ULong>,
    now: ULong,
    observed: (ActivityEntry, ULong) -> Boolean = ::activityNeedsObservation,
    periodFor: (ActivityEntry) -> ULong = ::activityObservationPeriodFor,
): List<ActivityEntry> =
    records.filter { record ->
        val last = observedAtMs[record.hash]
        (observed(record, now) || record.hash in backfill) && (last == null || now - last >= periodFor(record))
    }
