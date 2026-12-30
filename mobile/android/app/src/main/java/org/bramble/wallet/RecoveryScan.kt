package org.bramble.wallet

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.bramble.core.CoreException
import org.bramble.core.InternalException
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.RecoveryCandidate
import org.bramble.core.RecoveryScanStep
import org.bramble.core.RecoverySelection
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.bramble.core.WalletCore
import org.bramble.core.recoveryLimits
import org.bramble.core.rpcChainIdRequest
import org.bramble.core.rpcVerifyChainId
import org.bramble.wallet.errors.friendlyError
import java.io.IOException
import java.net.URL

// "Find your accounts" over the core's sans-IO scan, twin of iOS RecoveryScanDriver.swift and
// RpcTransport.swift. The core derives every address and judges every answer; this layer moves
// bytes and keeps the user's picks.

/** Moves a batch of core-built JSON-RPC bodies. */
fun interface RpcTransport {
    /**
     * Posts every request to one endpoint that proved [network]'s chain and returns the replies
     * (in any order; the core matches them by id). Throws when no endpoint answers them all.
     */
    suspend fun send(
        requests: List<RpcRequest>,
        network: NetworkInfo,
    ): List<RpcResponse>
}

/**
 * The first bundled endpoint that proves the chain, then every body with at most four in flight,
 * each through [RpcClient.post] (HTTPS, bounded replies, never a write).
 */
class LiveRpcTransport : RpcTransport {
    override suspend fun send(
        requests: List<RpcRequest>,
        network: NetworkInfo,
    ): List<RpcResponse> =
        withContext(Dispatchers.IO) {
            val gate = Semaphore(MAX_IN_FLIGHT)
            // The loop fails over to the next proven endpoint as the iOS twin does; the last
            // endpoint's failure becomes the cause of the final error.
            var lastFailure: Throwable? = null
            val responses =
                network.rpcUrls.map(::URL).firstNotNullOfOrNull { url ->
                    if (proves(url, network)) {
                        attempt(url, requests, gate).onFailure { lastFailure = it }.getOrNull()
                    } else {
                        null
                    }
                }
            responses ?: throw IllegalStateException("no endpoint reachable", lastFailure)
        }

    /**
     * Every reply from [url], or the failure that ended this endpoint's attempt. A nested scope per
     * endpoint: one failed POST cancels only this endpoint's siblings and surfaces here.
     * Cancellation of the caller is rethrown, never swallowed.
     */
    private suspend fun attempt(
        url: URL,
        requests: List<RpcRequest>,
        gate: Semaphore,
    ): Result<List<RpcResponse>> =
        try {
            Result.success(postAll(url, requests, gate))
        } catch (cancelled: CancellationException) {
            currentCoroutineContext().ensureActive()
            Result.failure(cancelled)
        } catch (failed: IOException) {
            Result.failure(failed)
        } catch (failed: IllegalStateException) {
            Result.failure(failed)
        }

    /** True when [url] answers the chain-id probe with [network]'s chain; any failure is false. */
    private fun proves(
        url: URL,
        network: NetworkInfo,
    ): Boolean =
        runCatching { rpcVerifyChainId(RpcClient.post(url, rpcChainIdRequest(0u)), 0u, network.network) }
            .getOrDefault(false)

    /**
     * Posts every request to [url], at most [MAX_IN_FLIGHT] at once, each reply bounded by its
     * request. The first failure of a required read cancels the rest; an optional (advisory) read
     * that fails answers an empty body, which the core judges as no answer.
     */
    private suspend fun postAll(
        url: URL,
        requests: List<RpcRequest>,
        gate: Semaphore,
    ): List<RpcResponse> =
        coroutineScope {
            requests
                .map { request ->
                    async {
                        gate.withPermit { RpcResponse(request.id, postOne(url, request)) }
                    }
                }.awaitAll()
        }

    private fun postOne(
        url: URL,
        request: RpcRequest,
    ): String {
        val maxBytes = request.maxResponseBytes.coerceAtMost(Int.MAX_VALUE.toULong()).toInt()
        return try {
            RpcClient.post(url, request.body, maxBytes = maxBytes)
        } catch (failed: IOException) {
            if (request.optional) "" else throw failed
        } catch (failed: IllegalStateException) {
            if (request.optional) "" else throw failed
        }
    }
}

/** How many recovery reads one endpoint serves at once. */
private const val MAX_IN_FLIGHT = 4

/**
 * Runs "Find your accounts" for the UI: drives the core's scan steps through an [RpcTransport] and
 * keeps the candidates, the status line, and the person's picks (bounded by the core's
 * `maxSelections`). Main-thread state; the core derives every address and judges every reply, and
 * a [cancel] or restart drops any result still in flight.
 *
 * **Addresses (A15b/c; key custody).** A pick carries `(family, index, class, ladder)` and, only for
 * a row the core found by its pasted address, that address: [selectionFor] is the one place a
 * selection is built, and only a `byAddress` row from `AddressLookup.submit` in this driver's
 * current generation is in [found]. Scan rows never carry one. Before a write with address picks,
 * [restore] runs each lookup again and stops at the first refusal; the core then accepts an address
 * only against that fresh proof of the same network, family, class and coordinate. A lookup's
 * witness bodies go only to `witnessRpcUrl()` and its primary bodies only to `primaryRpcUrls()`.
 * Addresses and replies are never logged. Twin of iOS `RecoveryScanDriver`.
 */
class RecoveryScanDriver(
    private val core: WalletCore,
    private val transport: RpcTransport,
) {
    /** The scan's rows, in the core's order. */
    private var scanned by mutableStateOf(emptyList<RecoveryCandidate>())

    /** Rows found by a pasted address in this generation, in the order they were found. */
    var found by mutableStateOf(emptyList<RecoveryCandidate>())
        private set

    /** The scan's rows, then each row found by address that the scan does not already list. */
    val candidates: List<RecoveryCandidate>
        get() {
            val listed = scanned.map { it.address }.toSet()
            return scanned + found.filter { it.address !in listed }
        }

    /** True while a pasted address is being looked up; one lookup at a time. */
    var finding by mutableStateOf(false)
        private set

    /** True while picks are re-proved and written; the finder waits. */
    var restoring by mutableStateOf(false)
        private set

    /** Bumped by every restart and cancel; a result from an older generation is dropped. */
    var generation by mutableStateOf(0)
        private set

    /** The core's progress line, or the paused message after a failure. */
    var status by mutableStateOf("Ready to search.")
        private set

    /** True once the core reports the automatic search finished. */
    var complete by mutableStateOf(false)
        private set

    /** True while a scan is running; a second scan is refused until it ends. */
    var scanning by mutableStateOf(false)
        private set

    /** True when the last scan stopped on a failure (network or core); retry resumes it. */
    var failed by mutableStateOf(false)
        private set

    /** Keys of the checked rows. */
    var selected by mutableStateOf(emptySet<String>())
        private set

    /** The checked rows as restore input, each built by [selectionFor]. */
    val selections: List<RecoverySelection>
        get() = candidates.filter { it.key in selected }.map(::selectionFor)

    private var seen = emptySet<String>()
    private val maxSelections = recoveryLimits().maxSelections.toInt()

    /** The scan the driver runs ([run]), so [cancel] can stop it and a new one can wait for it. */
    private var work: Job? = null

    /**
     * Runs a fresh search, or with [manual] checks one index, in [scope] as the driver's one job.
     * It starts only once the scan before it (this driver's, or [after], a replaced driver's) has
     * stopped, so two scans never share the core's scan state and its request ids.
     */
    fun run(
        scope: CoroutineScope,
        network: NetworkInfo,
        manual: UInt? = null,
        after: Job? = null,
    ) {
        val previous = work
        previous?.cancel()
        work =
            scope.launch {
                after?.join()
                previous?.join()
                if (manual == null) start(network) else scan(network, manual)
            }
    }

    /** Clears every row and pick, resets the core's scan, and runs the automatic search. */
    suspend fun start(network: NetworkInfo) {
        generation += 1
        scanned = emptyList()
        found = emptyList()
        finding = false
        complete = false
        selected = emptySet()
        seen = emptySet()
        core.recoveryScanReset()
        status = "Searching every account type. This can take a minute or two."
        scan(network, null)
    }

    /**
     * Stops the running scan (the screen left, or the search is being replaced) and drops its rows
     * and picks; the person retries to search again. Returns the stopped scan, for a replacement to
     * wait on.
     */
    fun cancel(): Job? {
        generation += 1
        work?.cancel()
        scanning = false
        finding = false
        scanned = emptyList()
        found = emptyList()
        selected = emptySet()
        seen = emptySet()
        complete = false
        failed = true
        status = PAUSED
        return work
    }

    /**
     * Continues the automatic search to completion, or checks one [manual] index. Any failure
     * pauses the scan with a retry message instead of throwing; a [cancel] meanwhile discards it.
     */
    suspend fun scan(
        network: NetworkInfo,
        manual: UInt?,
    ) {
        if (scanning) return
        scanning = true
        failed = false
        val active = generation
        try {
            // Checked before every core call: a stopped scan's replies must never be handed to the
            // core, whose reset scan reuses the same request ids.
            do {
                ensureLive(active)
                var step = withContext(Dispatchers.Default) { core.recoveryScanNext(network.network, manual) }
                while (step.requests.isNotEmpty()) {
                    val responses = transport.send(step.requests, network)
                    ensureLive(active)
                    step = withContext(Dispatchers.Default) { core.recoveryScanSubmit(responses) }
                }
                ensureLive(active)
                apply(step)
            } while (manual == null && !complete)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (ignored: Exception) {
            // By design any failure pauses the scan with fixed retry copy; its detail is not shown.
            if (active == generation) {
                failed = true
                status = PAUSED
            }
        } finally {
            if (active == generation) scanning = false
        }
    }

    private fun apply(step: RecoveryScanStep) {
        for (candidate in step.candidates) {
            if (candidate.key in seen) continue
            if (candidate.autoSelect) trySelect(candidate.key)
            seen = seen + candidate.key
        }
        scanned = step.candidates
        complete = step.complete
        status = step.status
        // Keep [selected] to rows the screen shows: a found row the scan now lists is hidden, so its
        // pick moves to the scan's row for that address and never holds one of the 40 places unseen.
        val shown = candidates
        val keys = shown.map { it.key }.toSet()
        for (key in selected - keys) {
            selected = selected - key
            val hidden = found.firstOrNull { it.key == key } ?: continue
            val row = shown.firstOrNull { it.address == hidden.address }
            if (row != null && row.selectable) trySelect(row.key)
        }
    }

    /** Checks [key] unless the bound is reached; true when it is (or already was) checked. */
    private fun trySelect(key: String): Boolean {
        if (key !in selected && selected.size < maxSelections) selected = selected + key
        return key in selected
    }

    /** Checks or unchecks one row; false when the 40-account bound refuses it. */
    fun toggle(candidate: RecoveryCandidate): Boolean {
        if (candidate.key in selected) {
            selected = selected - candidate.key
            return true
        }
        return candidate.selectable && trySelect(candidate.key)
    }

    /**
     * Commits the picks in one vault write through [write] (first run's restore or the settings
     * screen's own import); returns how many were added. Every pick by address is looked up again
     * first, at most [REPROOFS] at once; the first refusal is thrown and nothing is written. A
     * refused write is never retried. The write gets [network]'s id, the network the picks were
     * found and proved on. Throws [RestoreInterrupted] while another write runs or once the search
     * restarts under it.
     */
    suspend fun restore(
        network: NetworkInfo,
        write: suspend (NetworkId, List<RecoverySelection>) -> Int,
    ): Int {
        if (restoring) throw RestoreInterrupted()
        restoring = true
        try {
            val picks = selections
            val active = generation
            val gate = Semaphore(REPROOFS)
            coroutineScope {
                picks
                    .mapNotNull { it.address }
                    .map { address -> async { gate.withPermit { lookupAddress(core, transport, address, network) } } }
                    .awaitAll()
            }
            // A restart or cancel while re-proving: these picks are no longer the screen's.
            if (active != generation) throw RestoreInterrupted()
            return write(network.network, picks)
        } finally {
            restoring = false
        }
    }

    /**
     * "Can't find it? Paste the account address": looks [text] up and lists the account it finds in
     * its family, picked unless it is already in the wallet or the 40-pick bound is reached.
     * Returns the line to show under the finder; empty when the lookup was refused to start or its
     * answer arrived after a restart.
     */
    suspend fun find(
        text: String,
        network: NetworkInfo,
    ): String {
        if (scanning || finding || restoring) return ""
        finding = true
        val active = generation
        return try {
            val candidate = lookupAddress(core, transport, text.trim(), network)
            if (active == generation) listFound(candidate) else ""
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (refused: CoreException) {
            if (active == generation) finderLine(refused, network.name) else ""
        } catch (ignored: InternalException) {
            if (active == generation) FINDER_FALLBACK else ""
        } finally {
            if (active == generation) finding = false
        }
    }

    /** Lists a found row and picks the row shown for its address; returns the finder's line. */
    private fun listFound(candidate: RecoveryCandidate): String {
        if (found.none { it.key == candidate.key }) found = found + candidate
        // The row shown for this address: the scan's own when it already lists it.
        val row = candidates.firstOrNull { it.address == candidate.address } ?: candidate
        if (candidate.alreadyAdded || row.alreadyAdded) return "${candidate.title} is already in this wallet."
        if (row.selectable) trySelect(row.key)
        return "Found ${candidate.title}."
    }
}

/**
 * Throws unless a scan of generation [active] may still touch the core's scan state: a
 * cancellation as such, a superseded generation as [StaleScan], which [scan] drops silently.
 */
private suspend fun RecoveryScanDriver.ensureLive(active: Int) {
    currentCoroutineContext().ensureActive()
    if (active != generation) throw StaleScan()
}

/** A superseded scan stopping before its next core call ([RecoveryScanDriver.cancel]). */
private class StaleScan : Exception("the account search was replaced")

/** The write was not made: another is running, or the search restarted under it. */
class RestoreInterrupted : Exception("the account write was not made")

/** How many picks by address are proved again at once before a write. */
private const val REPROOFS = 4

private const val PAUSED = "Account search paused. Check the network and retry."

/**
 * Commits the discovery picks in one vault write on [network] (the scan's network; tests default
 * to the store's); returns how many were restored.
 */
suspend fun WalletStore.restoreRecoveredAccounts(
    selections: List<RecoverySelection>,
    network: NetworkId = this.network.value,
): Int = accountCall(reload = false) { it.restoreRecoveredAccounts(network, selections) }.size

/**
 * "Find my other accounts": adds the picks to an unlocked wallet in one vault write on [network]
 * (the core refuses while recovery is pending), makes the first active, and reloads.
 * Returns how many were added.
 */
suspend fun WalletStore.importOwnAccounts(
    network: NetworkId,
    selections: List<RecoverySelection>,
): Int = accountCall { it.importOwnAccounts(network, selections) }.size

/**
 * Whether "Find my other accounts" is offered: a wallet with a phrase that has finished first-run
 * recovery. Unlike [hasRecoveryPhrase], a failed read hides it.
 */
val WalletStore.canFindOwnAccounts: Boolean
    get() =
        runCatching { walletCore.hasRecoveryPhrase() && !walletCore.recoveryPending() }.getOrDefault(false)

/** A write's failure in the reader's words: the core's refusal through [friendlyError], else [context]. */
fun recoveryFailure(
    error: Throwable,
    context: String,
): String = (error as? CoreException.InvalidInput)?.let { friendlyError(it.reason, context) } ?: context
