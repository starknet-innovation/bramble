package org.bramble.wallet.coordination

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import org.bramble.core.CoreException
import org.bramble.core.IntentState
import org.bramble.core.MultisigIntent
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
import org.bramble.core.Strk20SpendException
import org.bramble.core.Strk20SpendReview
import org.bramble.core.Strk20SpendSession
import org.bramble.core.redactEndpoints
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.privacy.Strk20ProofDriver
import org.bramble.wallet.privacy.callSet
import org.bramble.wallet.privacy.rawStrk20Refusal
import org.bramble.wallet.privacy.rawStrk20Spend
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

    /** A private send's Review or its review's Sign ([review], [confirmSpend]). */
    data object Transfer : Strk20Busy

    /** An unshield's Review or its review's Sign. */
    data object Withdraw : Strk20Busy

    /** "Unlock anyway". */
    data object Unlock : Strk20Busy

    /** A card's Sign, Share or Continue. */
    data class Card(
        /** The card's CallSet id. */
        val id: String,
    ) : Strk20Busy
}

/**
 * The extension's action row while the key is held: Register before the multisig is registered
 * (`canRegister`); once it is, Deposit (`canShield`), Transfer (`canSendPrivately`) and Withdraw
 * (`canUnshield`); nothing while the reading is unsettled, and no entry while an unsubmitted
 * request of its kind is listed in [cards] (the core has no way to discard one, and a second would
 * race it for the same nonce or notes).
 */
internal fun strk20Entries(
    reading: PrivacyReading,
    capabilities: PrivacyCapabilities,
    cards: List<Strk20CallSetReview> = emptyList(),
): List<Strk20Busy> {
    val open = cards.filterNot { it.submitted }.map { it.kind }.toSet()
    return when (reading) {
        PrivacyReading.Settled(PrivacyRegistration.UNREGISTERED) -> {
            listOfNotNull(
                Strk20Busy.Register.takeIf { capabilities.canRegister && Strk20CallSetKind.REGISTER !in open },
            )
        }

        PrivacyReading.Settled(PrivacyRegistration.REGISTERED) -> {
            listOf(
                Triple(Strk20Busy.Deposit, Strk20CallSetKind.DEPOSIT, capabilities.canShield),
                Triple(Strk20Busy.Transfer, Strk20CallSetKind.TRANSFER, capabilities.canSendPrivately),
                Triple(Strk20Busy.Withdraw, Strk20CallSetKind.WITHDRAW, capabilities.canUnshield),
            ).filter { (_, kind, offered) -> offered && kind !in open }.map { it.first }
        }

        else -> {
            emptyList()
        }
    }
}

/**
 * "Continue" on a card: this wallet's own request, signed to its threshold and not submitted. A
 * register or deposit proves, or once proved proposes again unless an intent of its kind is still
 * live ([proposed]); a relayed send or unshield only proves (once proved, its card offers Send).
 */
internal fun strk20Continues(
    card: Strk20CallSetReview,
    proposed: Set<Strk20CallSetKind> = emptySet(),
): Boolean {
    if (!card.preparedHere || card.submitted || card.signed < card.threshold) return false
    return if (strk20Relayed(card.kind)) !card.proofReady else !(card.proofReady && card.kind in proposed)
}

/** A private send or unshield: relayed with a fee, never proposed as an intent. */
internal fun strk20Relayed(kind: Strk20CallSetKind): Boolean =
    kind == Strk20CallSetKind.TRANSFER || kind == Strk20CallSetKind.WITHDRAW

/**
 * Whether this build offers a card's controls (Continue, Sign, Share, Send, Refresh), a co-owner's
 * card included: a register by `canRegister`, a deposit by `canShield`, a send by
 * `canSendPrivately` and an unshield by `canUnshield`, the last two only while the card shows the
 * relay fee the digest also signs for ([MultisigStrk20CardText.fee]).
 */
internal fun strk20Writes(
    card: Strk20CallSetReview,
    capabilities: PrivacyCapabilities,
    network: NetworkInfo,
): Boolean =
    when (card.kind) {
        Strk20CallSetKind.REGISTER -> capabilities.canRegister
        Strk20CallSetKind.DEPOSIT -> capabilities.canShield
        Strk20CallSetKind.TRANSFER -> capabilities.canSendPrivately && MultisigStrk20CardText.fee(card, network) != null
        Strk20CallSetKind.WITHDRAW -> capabilities.canUnshield && MultisigStrk20CardText.fee(card, network) != null
    }

// ponytail: matched on the core's summaries (`propose.rs`); a CallSet id on the intent would be exact.
private val ACCOUNT_INTENT_KINDS =
    mapOf(
        "Register the multisig viewing key" to Strk20CallSetKind.REGISTER,
        "Shield into the multisig" to Strk20CallSetKind.DEPOSIT,
    )

/** The kinds of [intents] that are live proof-bearing intents: neither stale nor rejected. */
internal fun strk20ProposedKinds(intents: List<MultisigIntent>): Set<Strk20CallSetKind> =
    intents
        .filterNot { it.state == IntentState.STALE || it.state == IntentState.REJECTED }
        .mapNotNull { ACCOUNT_INTENT_KINDS[it.summary] }
        .toSet()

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
    internal val coordination: CoordinationStore,
    /** The network the multisig is on, which every card names. */
    val network: NetworkInfo,
    internal val multisigId: String,
    private val signers: () -> List<String>,
) {
    /** The CallSet cards, refreshed after each action and on load. */
    var cards by mutableStateOf(emptyList<Strk20CallSetReview>())
        private set

    /** The kinds with a live proof-bearing intent stored here, so a proved request is not proposed twice. */
    var proposed by mutableStateOf(emptySet<Strk20CallSetKind>())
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

    /** The private send or unshield on review, if any: the core's frozen review and its session. */
    var spend by mutableStateOf<Pair<Strk20SpendReview, Strk20SpendSession>?>(null)
        internal set

    /** "Unlock anyway" is offered: a relay's outcome is unknown, or an earlier write holds this multisig. */
    var unlockOffered by mutableStateOf(false)
        internal set

    /** Opens a proposed intent's card (the screen's navigation). */
    var onProposed: (String) -> Unit = {}

    internal val core get() = coordination.core

    /** Reads the CallSet cards under a fresh authority read; an unread authority keeps the last ones. */
    suspend fun loadCards() {
        val read = runCatching { multisigStrk20Authority(coordination, network, multisigId) }.getOrNull() ?: return
        cards = runCatching { work { core.multisigStrk20Callsets(multisigId, read) } }.getOrDefault(emptyList())
        proposed =
            strk20ProposedKinds(runCatching { work { core.multisigIntents(multisigId) } }.getOrDefault(emptyList()))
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
            val signed = coordination.signLocally(network, multisigId, signers(), card.id)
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

    /**
     * A card's Continue: proves the signed request and freezes its intent, or, once proved, freezes it
     * again (a failed or interrupted proposal; the core reads the stored proof).
     */
    suspend fun resume(card: Strk20CallSetReview) =
        run(Strk20Busy.Card(card.id)) {
            if (card.proofReady) propose(card.id) else prove(card.id, strk20Relayed(card.kind))
        }

    /** Round one: the held CallSet, signed here; proved at once when that meets the threshold. */
    internal suspend fun collect(session: Strk20CallSetPreparation): String {
        val held =
            driver().callSet(session) as? Strk20ProofStep.Held
                ?: throw Strk20ProofException.Refused()
        val signed = coordination.signLocally(network, multisigId, signers(), held.review.id)
        if (signed.signed < signed.threshold) return MultisigSetupCopy.strk20Waiting
        return prove(signed.id, strk20Relayed(held.review.kind))
    }

    /**
     * Round two: the proof, then for a register or deposit the proof-bearing intent, whose card
     * opens; a relayed send or unshield waits on its card's Send.
     */
    private suspend fun prove(
        id: String,
        relayed: Boolean,
    ): String {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        val session = work { core.resumeMultisigStrk20Callset(id, read) }
        val proved =
            driver().callSet(session) as? Strk20ProofStep.CallSetProved
                ?: throw Strk20ProofException.Refused()
        return if (relayed) MultisigSetupCopy.strk20SendWhenReady else propose(proved.id)
    }

    /** The proof-bearing intent over the proof the core holds for [id]; its card opens. */
    private suspend fun propose(id: String): String {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        val proposal = work { core.proposeMultisigStrk20Account(id, read) }
        val step = runPlan(network, coordination.txPost) { proposal.advance(it) }
        if (step !is MultisigTxStep.Proposed) throw MultisigTxException(step)
        onProposed(step.intentId)
        return MultisigSetupCopy.strk20SignIt
    }

    /** Runs one action, then reloads the cards. */
    internal suspend fun run(
        action: Strk20Busy,
        body: suspend () -> String?,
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
 * A private action's refusal. A core reason goes through [friendlyError]; one it has no sentence for
 * (it would come back as written) reads "Couldn't prepare this private action."
 */
internal fun describeStrk20Refusal(error: Throwable): String {
    val raw =
        when (error) {
            is Strk20ProofException -> rawStrk20Refusal(error)
            is Strk20SpendException -> rawStrk20Spend(error, unshield = false)
            is CoreException.InvalidInput -> error.reason
            is CoreException.Coordination -> error.reason
            else -> null
        }
    val friendly = raw?.let { friendlyError(it, MultisigSetupCopy.strk20PrepareFailed) }
    return when {
        raw == null && error is Strk20ProofException -> MultisigSetupCopy.strk20PrepareFailed
        raw == null || friendly == null -> describeRefusal(error)
        friendly == raw.trim() -> MultisigSetupCopy.strk20PrepareFailed
        else -> redactEndpoints(friendly)
    }
}

// ponytail: tries each local signer in turn; a per-card "who signed" from the core would pick directly.

/** Signs [id] with the first of [signers] the core accepts (one that has not signed). */
private suspend fun CoordinationStore.signLocally(
    network: NetworkInfo,
    multisigId: String,
    signers: List<String>,
    id: String,
): Strk20CallSetReview {
    val read = multisigStrk20Authority(this, network, multisigId)
    // The extension's refusal when no local account signs for this multisig.
    var refusal: Throwable =
        CoordinationStore.Refusal(
            friendlyError("selected account is not a current Argent multisig signer"),
        )
    for (signer in signers) {
        val signed = runCatching { work { core.signMultisigStrk20Callset(id, signer, read) } }
        signed.getOrNull()?.let { return it }
        refusal = signed.exceptionOrNull() ?: refusal
        if (refusal is CancellationException) throw refusal
    }
    throw refusal
}

/** The proof host for this multisig: every RPC on the endpoint that proves its chain. */
internal fun MultisigStrk20Actions.driver() =
    Strk20ProofDriver(RpcEndpoint(network, coordination.txPost), network.network, {
        SystemClock.elapsedRealtime().toULong()
    })
