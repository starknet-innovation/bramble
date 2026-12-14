package org.bramble.wallet.coordination

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import org.bramble.core.MultisigAuthorityRead
import org.bramble.core.MultisigAuthorityStatus
import org.bramble.core.MultisigStrk20KeyStatus
import org.bramble.core.NetworkInfo
import org.bramble.core.TokenPreferences
import org.bramble.wallet.WalletStore
import org.bramble.wallet.portfolio.tokensChanged
import org.bramble.wallet.privacy.PrivacyModel
import org.bramble.wallet.privacy.PrivacyWrites
import java.net.URL

// A shared account's private balances, twin of the iOS `MultisigStrk20Key`
// (`multisig-strk20-key-ui.ts`). The key stays in the core: Kotlin sees only its status, and every
// call that uses it takes a fresh authority read the core pinned to this unlock. Receiving a
// co-owner's key is the coordination sync's job; the screen calls `load()` after one.
// See mobile/docs/privacy-writes.md §12.

/** Where the section stands: loading, a failed status read, or the key's status. */
sealed interface Strk20KeyPhase {
    /** The status has not been read yet. */
    data object Loading : Strk20KeyPhase

    /** The status could not be read (the extension's `loadFailed` alert). */
    data object Failed : Strk20KeyPhase

    /** The key's [status] for the network's pool. */
    data class Ready(
        val status: MultisigStrk20KeyStatus,
    ) : Strk20KeyPhase
}

/** The section's controls. */
enum class Strk20KeyControl {
    /** Create key, while this wallet has none. */
    CREATE,

    /** Share key, once held. */
    SHARE,

    /** Drop key: forgets this wallet's key or conflict mark. */
    DROP,
}

/**
 * The extension's `apply`: Create while absent, Share once held (the core refuses a conflict's),
 * Drop whenever this wallet has a key or a conflict mark. Create and Share need [canWrite].
 */
internal fun strk20KeyControls(
    status: MultisigStrk20KeyStatus,
    canWrite: Boolean,
): List<Strk20KeyControl> =
    when (status) {
        MultisigStrk20KeyStatus.ABSENT -> if (canWrite) listOf(Strk20KeyControl.CREATE) else emptyList()
        MultisigStrk20KeyStatus.HELD -> listOfNotNull(Strk20KeyControl.SHARE.takeIf { canWrite }, Strk20KeyControl.DROP)
        MultisigStrk20KeyStatus.CONFLICT -> listOf(Strk20KeyControl.DROP)
    }

/** The status line under the note: the drop prompt while armed, else what the key state says. */
internal fun strk20KeyLine(
    status: MultisigStrk20KeyStatus,
    dropArmed: Boolean,
): String? =
    when {
        dropArmed -> MultisigSetupCopy.strk20DropPrompt
        status == MultisigStrk20KeyStatus.HELD -> MultisigSetupCopy.strk20Held
        status == MultisigStrk20KeyStatus.CONFLICT -> MultisigSetupCopy.syncKeyConflict
        else -> null
    }

/**
 * Whether the section shows: a network with a pool ([configured]), then either a build that can
 * create the key or a key (or conflict) this wallet already has. Hidden while the status is
 * unknown in a build that cannot write, so a release build never shows an empty section.
 */
internal fun strk20SectionShows(
    phase: Strk20KeyPhase,
    configured: Boolean,
    canWrite: Boolean,
): Boolean =
    configured &&
        (canWrite || (phase is Strk20KeyPhase.Ready && phase.status != MultisigStrk20KeyStatus.ABSENT))

/**
 * Whether this build offers the key's writes (Create, Share): registration's capability, as the key
 * exists only to register and read ([PrivacyWrites], the debug switch included).
 */
internal val strk20KeyWrites: Boolean get() = PrivacyWrites.capabilities.canRegister

/**
 * The section's state and its core calls for the shared account [multisigId], over [coordination]'s
 * core and chain transport; a share in flight is its `shareJob`, so a lock closes the relay sockets
 * as it does an intent share's. The balance read is a [PrivacyModel] of its own, apart from the active
 * account's. [preferences] are the tracked tokens a read covers, and [persist] saves them after a
 * read that finished.
 */
class MultisigStrk20Key(
    private val coordination: CoordinationStore,
    private val network: NetworkInfo,
    private val multisigId: String,
    private val preferences: () -> TokenPreferences,
    private val persist: () -> Unit,
    signers: () -> List<String> = { emptyList() },
) {
    /** Loading, failed, or the key's status. */
    var phase by mutableStateOf<Strk20KeyPhase>(Strk20KeyPhase.Loading)
        private set

    /** The control whose work is in flight. */
    var busy by mutableStateOf<Strk20KeyControl?>(null)
        private set

    /** The last action's line: a refusal ([failed]), or what a share or drop did. */
    var result by mutableStateOf<String?>(null)
        private set

    /** Whether [result] is a refusal. */
    var failed by mutableStateOf(false)
        private set

    /** Drop asks once: the first tap arms it and says what it does, the second forgets the key. */
    var dropArmed by mutableStateOf(false)
        private set

    /** The balances the key reads. */
    val balances = PrivacyModel()

    /** Register, Deposit and the CallSet cards, over the same core and transports. */
    val actions = MultisigStrk20Actions(coordination, network, multisigId, signers, preferences)

    private val core get() = coordination.core

    /** Reads the key status, then the balances when the key is held. Run on open and after a sync. */
    suspend fun load() {
        val status = runCatching { work { core.multisigStrk20KeyStatus(multisigId) } }.getOrNull()
        if (status == null) {
            phase = Strk20KeyPhase.Failed
            balances.reset()
            return
        }
        phase = Strk20KeyPhase.Ready(status)
        if (status != MultisigStrk20KeyStatus.HELD) return balances.reset()
        actions.loadCards()
        // A failed authority read fails the balance read, which offers Try again.
        val read = runCatching { authority() }.getOrNull()
        val tokens = preferences()
        val finished =
            balances.refresh(core, network, multisigId, tokens) {
                core.prepareMultisigPrivacyRead(multisigId, checkNotNull(read) { AUTHORITY_UNREADABLE }, tokens)
            }
        // A finished read may have tracked a privately held curated token: save it.
        if (finished) persist()
    }

    /** Creates the key under a fresh authority read; the status line then says it is held. */
    suspend fun create() =
        run(Strk20KeyControl.CREATE) {
            val read = authority()
            work { core.createMultisigStrk20Key(multisigId, read) }
            null
        }

    /**
     * Gift-wraps the key for every saved co-signer and publishes the wraps (`NostrPublishPlan`), as
     * an intent's share. The success copy is the intent share's, as the extension's.
     */
    suspend fun share() =
        run(Strk20KeyControl.SHARE) {
            val read = authority()
            val now = (System.currentTimeMillis() / MILLIS_PER_SECOND).toULong()
            // Held as the store's shareJob, as `CoordinationStore.share`: a lock cancels it.
            coroutineScope {
                val job =
                    async(Dispatchers.IO) {
                        val plan = core.shareMultisigStrk20Key(multisigId, read, now)
                        publish(plan, core.relayPolicy())
                        plan.outcome()
                    }
                coordination.shareJob = job
                try {
                    shareResult(job.await())
                } finally {
                    if (coordination.shareJob === job) coordination.shareJob = null
                }
            }
        }

    /** The first tap arms Drop and shows its prompt; the second forgets this wallet's key. */
    suspend fun drop() {
        if (!dropArmed) {
            // The prompt replaces the last action's line, as the extension's one status line.
            dropArmed = true
            result = null
            return
        }
        run(Strk20KeyControl.DROP) {
            work { core.forgetMultisigStrk20Key(multisigId) }
            MultisigSetupCopy.strk20Forgot
        }
    }

    /** Runs one control's work, then reloads; a refusal reads through [describeRefusal]. */
    private suspend fun run(
        control: Strk20KeyControl,
        body: suspend () -> String?,
    ) {
        if (busy != null) return
        busy = control
        if (control != Strk20KeyControl.DROP) dropArmed = false
        val outcome = runCatching { body() }
        busy = null
        dropArmed = false
        outcome.exceptionOrNull()?.let { if (it is CancellationException) throw it }
        failed = outcome.isFailure
        result = outcome.fold({ it }, ::describeRefusal)
        load()
    }

    private suspend fun authority(): MultisigAuthorityRead = multisigStrk20Authority(coordination, network, multisigId)
}

/**
 * A fresh authority read of the multisig [multisigId], pinned by the core to this unlock, over each
 * endpoint until one answers. No endpoint answering is the extension's unverified refusal; any other
 * status goes to the core, which refuses it with its own reason.
 */
internal suspend fun multisigStrk20Authority(
    coordination: CoordinationStore,
    network: NetworkInfo,
    multisigId: String,
): MultisigAuthorityRead =
    withContext(Dispatchers.IO) {
        val core = coordination.core
        var last = core.multisigStrk20AuthorityRead(multisigId)
        for (url in network.rpcUrls) {
            val read = core.multisigStrk20AuthorityRead(multisigId)
            drive(
                coordination.chainPost,
                URL(url),
                { read.nextRequest() },
                read::acceptResponse,
                read::transportFailed,
            )
            last = read
            if (read.status() != MultisigAuthorityStatus.NETWORK_UNAVAILABLE) break
        }
        val status = last.status()
        if (status == null || status == MultisigAuthorityStatus.NETWORK_UNAVAILABLE) {
            throw CoordinationStore.Refusal(AUTHORITY_UNREADABLE)
        }
        last
    }

/** The private-balance section's model for the shared account [id], over the store's transports. */
fun WalletStore.multisigStrk20Key(id: String): MultisigStrk20Key =
    MultisigStrk20Key(
        coordination = coordination,
        network = networkInfo,
        multisigId = id,
        preferences = { portfolio.preferences },
        persist = { portfolio.tokensChanged() },
        signers = {
            coordination.multisigs
                .firstOrNull { it.id == id }
                ?.localSignerAccountIds
                .orEmpty()
        },
    )
