package org.bramble.wallet.coordination

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import org.bramble.core.MultisigTxStep
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyRegistration
import org.bramble.core.Strk20CallSetKind
import org.bramble.core.Strk20CallSetPreparation
import org.bramble.core.Strk20CallSetReview
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofStep
import org.bramble.wallet.RpcPost
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.privacy.Strk20ProofDriver
import org.bramble.wallet.privacy.callSet
import org.bramble.wallet.privacy.rawStrk20Refusal
import org.bramble.wallet.send.RpcEndpoint

// A shared account's private actions, twin of the iOS `MultisigStrk20Actions`
// (`multisig-strk20-key-ui.ts`): Register and Deposit, and the CallSet cards co-owners Sign and
// Share. Two rounds, as the core runs them (wallet-core `privacy/callsets_tests.rs`,
// `multisig_registration_callset_collects_two_signers_after_restart`): a fresh preparation is relayed
// to `Held` and signed here at once; with the threshold met, the resumed preparation is relayed to
// `CallSetProved`, `proposeMultisigStrk20Account` freezes the proof-bearing intent, and its card
// opens. The shared viewing key and the proof bytes never reach Kotlin. See
// mobile/docs/privacy-writes.md §12.

/** What the private actions can be busy with. */
sealed interface Strk20Busy {
    /** Register, from the action row. */
    data object Register : Strk20Busy

    /** Deposit's Continue, from the form. */
    data object Deposit : Strk20Busy

    /** A card's Sign, Share or Continue. */
    data class Card(
        /** The card's CallSet id. */
        val id: String,
    ) : Strk20Busy
}

/**
 * The extension's action row while the key is held: Register before the multisig is registered
 * (`canRegister`), Deposit once it is (`canShield`); nothing while the reading is unsettled.
 */
internal fun strk20Entries(
    reading: PrivacyReading,
    capabilities: PrivacyCapabilities,
): List<Strk20Busy> =
    when (reading) {
        PrivacyReading.Settled(PrivacyRegistration.UNREGISTERED) -> {
            listOfNotNull(
                Strk20Busy.Register.takeIf {
                    capabilities.canRegister
                },
            )
        }

        PrivacyReading.Settled(PrivacyRegistration.REGISTERED) -> {
            listOfNotNull(
                Strk20Busy.Deposit.takeIf {
                    capabilities.canShield
                },
            )
        }

        else -> {
            emptyList()
        }
    }

/**
 * "Continue" on a card: this wallet's own request, signed to its threshold and not yet proved. A
 * relayed send or unshield is not offered here.
 */
internal fun strk20Continues(card: Strk20CallSetReview): Boolean =
    card.preparedHere &&
        !card.proofReady &&
        card.signed >= card.threshold &&
        card.kind in setOf(Strk20CallSetKind.REGISTER, Strk20CallSetKind.DEPOSIT)

/** The extension's CallSet share result: everyone reached, or how many of them. */
internal fun strk20Shared(
    recipients: UInt,
    total: UInt,
): String {
    if (recipients < total) {
        throw CoordinationStore.Refusal(
            IntentCardText.fill(MultisigSetupCopy.strk20PartialShare, "reached" to "$recipients", "total" to "$total"),
        )
    }
    return IntentCardText.fill(MultisigSetupCopy.strk20SharedWith, "count" to "$recipients")
}

/**
 * The private actions of [multisigId] over [coordination]'s core and transports. [signers] are this
 * wallet's vault records among the multisig's signers; [onProposed] opens a proposed intent's card.
 */
class MultisigStrk20Actions(
    private val coordination: CoordinationStore,
    /** The network the multisig is on, which every card names. */
    val network: NetworkInfo,
    private val multisigId: String,
    private val signers: () -> List<String>,
) {
    /** The CallSet cards, refreshed after each action and on load. */
    var cards by mutableStateOf(emptyList<Strk20CallSetReview>())
        private set

    /** The action in flight. */
    var busy by mutableStateOf<Strk20Busy?>(null)
        private set

    /** The last action's line: what it did, or a refusal ([failed]). */
    var result by mutableStateOf<String?>(null)
        private set

    /** Whether [result] is a refusal. */
    var failed by mutableStateOf(false)
        private set

    /** Opens a proposed intent's card (the screen's navigation). */
    var onProposed: (String) -> Unit = {}

    private val core get() = coordination.core

    /** Reads the CallSet cards under a fresh authority read; an unread authority keeps the last ones. */
    suspend fun loadCards() {
        val read = runCatching { multisigStrk20Authority(coordination, network, multisigId) }.getOrNull() ?: return
        cards = runCatching { work { core.multisigStrk20Callsets(multisigId, read) } }.getOrDefault(emptyList())
    }

    /** Register: the held registration CallSet, signed here (proved at once when that meets the threshold). */
    suspend fun register() =
        run(Strk20Busy.Register) {
            val read = multisigStrk20Authority(coordination, network, multisigId)
            collect(work { core.prepareMultisigStrk20Registration(multisigId, read) })
        }

    /** A self-shield of [amount] (token units) of [token] into this multisig's private balance. */
    suspend fun deposit(
        token: String,
        amount: String,
    ) = run(Strk20Busy.Deposit) {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        collect(work { core.prepareMultisigStrk20Shield(multisigId, token, amount, read) })
    }

    /** A card's Sign: this wallet's fragment of the reviewed digest. */
    suspend fun sign(card: Strk20CallSetReview) =
        run(Strk20Busy.Card(card.id)) {
            val signed = signLocally(card.id)
            if (signed.signed <
                signed.threshold
            ) {
                MultisigSetupCopy.strk20SignedWaiting
            } else {
                MultisigSetupCopy.strk20Signed
            }
        }

    /** A card's Share, published as the key's share is, held as the store's `shareJob` for a lock. */
    suspend fun share(card: Strk20CallSetReview) =
        run(Strk20Busy.Card(card.id)) {
            val read = multisigStrk20Authority(coordination, network, multisigId)
            val now = (System.currentTimeMillis() / MILLIS_PER_SECOND).toULong()
            coroutineScope {
                val job =
                    async(Dispatchers.IO) {
                        val plan = core.shareMultisigStrk20Callset(card.id, read, now)
                        publish(plan, core.relayPolicy())
                        plan.outcome()
                    }
                coordination.shareJob = job
                try {
                    val outcome = job.await()
                    strk20Shared(outcome.recipients, outcome.totalRecipients)
                } finally {
                    if (coordination.shareJob === job) coordination.shareJob = null
                }
            }
        }

    /** A card's Continue: proves the signed request and freezes its intent. */
    suspend fun resume(card: Strk20CallSetReview) = run(Strk20Busy.Card(card.id)) { prove(card.id) }

    /** Round one: the held CallSet, signed here; proved at once when that meets the threshold. */
    private suspend fun collect(session: Strk20CallSetPreparation): String {
        val held =
            proofDriver(network, coordination.txPost).callSet(session) as? Strk20ProofStep.Held
                ?: throw Strk20ProofException.Refused()
        val signed = signLocally(held.review.id)
        if (signed.signed < signed.threshold) return MultisigSetupCopy.strk20Waiting
        return prove(signed.id)
    }

    /** Round two: the proof, then the proof-bearing intent, whose card opens. */
    private suspend fun prove(id: String): String {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        val session = work { core.resumeMultisigStrk20Callset(id, read) }
        val proved =
            proofDriver(network, coordination.txPost).callSet(session) as? Strk20ProofStep.CallSetProved
                ?: throw Strk20ProofException.Refused()
        val proposal = work { core.proposeMultisigStrk20Account(proved.id, read) }
        val step = runPlan(network, coordination.txPost) { proposal.advance(it) }
        if (step !is MultisigTxStep.Proposed) throw MultisigTxException(step)
        onProposed(step.intentId)
        return MultisigSetupCopy.strk20SignIt
    }

    // ponytail: tries each local signer in turn; a per-card "who signed" from the core would pick directly.
    private suspend fun signLocally(id: String): Strk20CallSetReview {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        // The extension's refusal when no local account signs for this multisig.
        var refusal: Throwable =
            CoordinationStore.Refusal(
                friendlyError("selected account is not a current Argent multisig signer"),
            )
        for (signer in signers()) {
            val signed = runCatching { work { core.signMultisigStrk20Callset(id, signer, read) } }
            signed.getOrNull()?.let { return it }
            refusal = signed.exceptionOrNull() ?: refusal
            if (refusal is CancellationException) throw refusal
        }
        throw refusal
    }

    /** Runs one action, then reloads the cards. */
    private suspend fun run(
        action: Strk20Busy,
        body: suspend () -> String,
    ) {
        if (busy != null) return
        busy = action
        val outcome = runCatching { body() }
        busy = null
        outcome.exceptionOrNull()?.let { if (it is CancellationException) throw it }
        failed = outcome.isFailure
        result = outcome.fold({ it }, ::describeStrk20Refusal)
        loadCards()
    }
}

/**
 * A private action's refusal: a proof refusal reads the extension's copy ([rawStrk20Refusal]), else
 * "Couldn't prepare this private action."; anything else [describeRefusal].
 */
internal fun describeStrk20Refusal(error: Throwable): String =
    if (error is Strk20ProofException) {
        rawStrk20Refusal(error)?.let { friendlyError(it) } ?: MultisigSetupCopy.strk20PrepareFailed
    } else {
        describeRefusal(error)
    }

/** The proof host for a multisig action: every RPC on the endpoint that proves [network]'s chain. */
private fun proofDriver(
    network: NetworkInfo,
    post: RpcPost,
) = Strk20ProofDriver(RpcEndpoint(network, post), network.network, { SystemClock.elapsedRealtime().toULong() })
