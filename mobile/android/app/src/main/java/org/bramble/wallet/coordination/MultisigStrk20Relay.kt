package org.bramble.wallet.coordination

import org.bramble.core.CoreException
import org.bramble.core.PrivacyReply
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.Strk20CallSetKind
import org.bramble.core.Strk20CallSetReview
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20SpendException
import org.bramble.core.Strk20SpendKind
import org.bramble.core.Strk20SpendStep
import org.bramble.core.formatTokenAmount
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.privacy.PrivacyCopy
import org.bramble.wallet.privacy.rawStrk20Spend
import org.bramble.wallet.privacy.refresh
import org.bramble.wallet.privacy.submit
import org.bramble.wallet.send.SendFailureText

// A shared account's private send and unshield, twin of the iOS `MultisigStrk20Actions+Relay.swift`
// (the extension's `proveRelay`, then its relay `submit`), in the order wallet-core runs them
// (`privacy/multisig_spend_tests.rs`, `a_multisig_spend_holds_its_callset_with_the_frozen_fee`;
// `privacy/multisig_relay_tests.rs`, `a_proved_multisig_spend_is_journaled_relayed_once_and_recorded`):
// the core's frozen review with the relay fee; its Sign (`confirmMultisig`) compiles the CallSet with
// exactly that fee and runs the register/deposit round (held, signed here, co-owners sign, Continue
// proves, no intent); the card's Send relays once (`submitMultisigStrk20Relay`). An unknown outcome
// offers "Unlock anyway". An expired proof is forgotten by the core and the same action reviewed
// afresh. See mobile/docs/multisig-privacy.md §12.3.

/** The core's refusal while an earlier private write of this multisig is unresolved. */
private const val HELD_SCOPE = "an earlier private transaction"

/**
 * The spend form's Review: the core's frozen review of sending ([Strk20CallSetKind.TRANSFER]) or
 * unshielding ([Strk20CallSetKind.WITHDRAW]) [amount] token units of [token] to [recipient].
 */
suspend fun MultisigStrk20Actions.review(
    kind: Strk20CallSetKind,
    token: String,
    amount: String,
    recipient: String,
) = run(if (kind == Strk20CallSetKind.WITHDRAW) Strk20Busy.Withdraw else Strk20Busy.Transfer) {
    openReview(kind, token, amount, recipient)
    null
}

/** The review's Sign: compiles the CallSet with the reviewed fee and runs its round. */
suspend fun MultisigStrk20Actions.confirmSpend() {
    val (review, session) = spend ?: return
    run(if (review.kind == Strk20SpendKind.UNSHIELD) Strk20Busy.Withdraw else Strk20Busy.Transfer) {
        spend = null
        collect(work { session.confirmMultisig() })
    }
}

/** Back from the review: the session is closed and nothing was signed. */
fun MultisigStrk20Actions.discardSpend() {
    spend?.second?.cancel()
    spend = null
}

/** A proved card's Send: the relay write, once; its answer reaches the core even if the screen goes. */
suspend fun MultisigStrk20Actions.send(card: Strk20CallSetReview) =
    run(Strk20Busy.Card(card.id)) {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        try {
            val submission =
                work { core.submitMultisigStrk20Relay(card.id, read, System.currentTimeMillis().toULong()) }
            when (val end = driver().submit(submission)) {
                is Strk20SpendStep.Submitted -> {
                    IntentCardText.fill(MultisigSetupCopy.strk20Sent, "hash" to end.transactionHash)
                }

                Strk20SpendStep.OutcomeUnknown -> {
                    unlockOffered = true
                    val unknown = SendFailure(SendFailureCode.SUBMISSION_INDETERMINATE, null)
                    throw CoordinationStore.Refusal(SendFailureText.message(unknown))
                }

                else -> {
                    throw Strk20ProofException.Refused()
                }
            }
        } catch (expired: Strk20SpendException.ProofExpired) {
            reviewAgain(card)
            friendlyError(rawStrk20Spend(expired, unshield = false).orEmpty())
        } catch (held: CoreException.InvalidInput) {
            if (HELD_SCOPE !in held.reason) throw held
            unlockOffered = true
            throw CoordinationStore.Refusal(PrivacyCopy.unlockBody)
        }
    }

/**
 * A proved card's Refresh (`refreshMultisigStrk20`): still in its window, or expired and forgotten,
 * in which case the same action is reviewed again with a fresh quote.
 */
suspend fun MultisigStrk20Actions.refresh(card: Strk20CallSetReview) =
    run(Strk20Busy.Card(card.id)) {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        val check = work { core.refreshMultisigStrk20(card.id, read) }
        try {
            driver().refresh(check)
            MultisigSetupCopy.strk20SendWhenReady
        } catch (_: Strk20ProofException.HeldProofExpired) {
            reviewAgain(card)
            null
        }
    }

/**
 * "Discard": this device's copy of a CallSet the relay has not accepted and whose proposed intent is
 * not [live], as the core allows (`discardMultisigStrk20Callset`). A co-owner's copies are untouched.
 */
internal fun strk20Discards(
    card: Strk20CallSetReview,
    live: Set<String> = emptySet(),
): Boolean = !card.submitted && card.proposedIntentId !in live

/** A card's Discard: forgets this device's copy of the CallSet, its held request and proof. */
suspend fun MultisigStrk20Actions.discard(card: Strk20CallSetReview) =
    run(Strk20Busy.Card(card.id)) {
        work { core.discardMultisigStrk20Callset(multisigId, card.id) }
        MultisigSetupCopy.strk20Discarded
    }

/** "Unlock anyway", after the person read that the earlier write could still land. */
suspend fun MultisigStrk20Actions.unlockAnyway() =
    run(Strk20Busy.Unlock) {
        val released =
            runCatching { work { core.unlockMultisigStrk20PendingWrite(multisigId) } }
                .getOrElse { throw CoordinationStore.Refusal(PrivacyCopy.unlockFailed) }
        unlockOffered = false
        if (released) PrivacyCopy.unlockDone else PrivacyCopy.unlockNone
    }

/** The card's own terms reviewed again: its token, amount and recipient, freshly quoted. */
private suspend fun MultisigStrk20Actions.reviewAgain(card: Strk20CallSetReview) {
    val token =
        network.tokens.firstOrNull { known ->
            card.tokenAddress?.let { MultisigStrk20CardText.same(known.address, it) } == true
        }
    val raw = card.amount
    val recipient = card.recipient
    if (token == null || raw == null || recipient == null) throw Strk20ProofException.Refused()
    openReview(card.kind, token.address, formatTokenAmount(raw, token.decimals, token.decimals), recipient)
}

/** Opens the core's spend session and drives it to its review, kept as [MultisigStrk20Actions.spend]. */
private suspend fun MultisigStrk20Actions.openReview(
    kind: Strk20CallSetKind,
    token: String,
    amount: String,
    recipient: String,
) {
    discardSpend()
    val read = multisigStrk20Authority(coordination, network, multisigId)
    val unshield = kind == Strk20CallSetKind.WITHDRAW
    try {
        val session =
            work {
                if (unshield) {
                    core.prepareMultisigStrk20Unshield(multisigId, token, amount, recipient, read)
                } else {
                    core.prepareMultisigStrk20PrivateSend(multisigId, token, amount, recipient, read)
                }
            }
        val first = work { session.advance(PrivacyReply.Start(0u)) }
        val review = driver().spend(session, first) as? Strk20SpendStep.Review
        if (review == null) {
            session.cancel()
            throw Strk20ProofException.Refused()
        }
        spend = review.review to session
    } catch (refused: Strk20SpendException) {
        // The single-signer spend's line for this refusal, its preparation failure named by mode.
        throw CoordinationStore.Refusal(friendlyError(rawStrk20Spend(refused, unshield).orEmpty()))
    }
}
