package org.bramble.wallet.coordination

import org.bramble.core.ArgentMultisigConfig
import org.bramble.core.ConfigChange
import org.bramble.core.IntentState
import org.bramble.core.MultisigIntent
import org.bramble.core.MultisigIntentReview
import org.bramble.core.MultisigTxFailure
import org.bramble.core.NostrShareOutcome
import org.bramble.core.ReviewText
import org.bramble.core.RiskFlag
import org.bramble.core.RiskFlagCode
import org.bramble.core.StaleOutcome
import org.bramble.core.StaleReason
import org.bramble.wallet.send.SendCopy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What an intent card offers and says for each state (`intentAction`, `compactIntentList`), and
 * the failure copy: the extension's words, and never a retry that could send a version twice.
 */
class MultisigTxTextTest {
    private fun intent(
        state: IntentState,
        signed: Int,
        stale: StaleReason? = null,
        outcome: StaleOutcome? = null,
    ) = MultisigIntent(
        id = "SN_SEPOLIA:0x1:0x2",
        multisigId = "SN_SEPOLIA:0x1",
        state = state,
        staleReason = stale,
        summary = "Transfer 1.5 STRK to 0x1234…5678",
        transactionHash = "0x2",
        sender = "0x1",
        nonce = "0x5",
        threshold = 2u,
        signerGuids = listOf("0xa", "0xb"),
        signedPublicKeys = List(signed) { "0x$it" },
        maxFee = null,
        calls = emptyList(),
        broadcastTransactionHash = null,
        `package` = "{}",
        change = null,
        nextConfig = null,
        staleOutcome = outcome,
    )

    @Test
    fun collectingSignsOrShares() {
        val collecting = intent(IntentState.COLLECTING, 1)
        assertEquals(
            IntentAction.SIGN to null,
            MultisigTxText.action(collecting, canSign = true, holdsSigner = true, fresh = true),
        )
        val (action, note) = MultisigTxText.action(collecting, canSign = false, holdsSigner = true, fresh = true)
        assertEquals(IntentAction.COPY_PACKAGE, action)
        assertEquals("This wallet has already signed. Share the package to collect the remaining signature.", note)
        assertEquals("Awaiting signatures · 1 of 2", MultisigTxText.status(collecting))
    }

    /**
     * A version the chain rejected or reverted (`settledStaleAction`) is never retried as signed:
     * its card offers only "Propose again", or "Continue new proposal" once one exists.
     */
    @Test
    fun settledStaleOnlyProposesAgain() {
        val leads =
            mapOf(
                StaleOutcome.REVERTED to "Failed on chain, fee paid, nothing transferred.",
                StaleOutcome.REJECTED to
                    "This version was not sent. Another signer may have sent a different version.",
                StaleOutcome.REJECTED_NONCE_UNUSED to "This version was not sent.",
            )
        for ((outcome, lead) in leads) {
            val settled = intent(IntentState.STALE, 2, StaleReason.FEE, outcome)
            assertFalse(IntentCardText.offersRetry(settled))
            assertEquals("Ready to review.", updatedNotice(settled))
            for (hasReplacement in listOf(false, true)) {
                val (action, note) =
                    MultisigTxText.action(
                        settled,
                        canSign = true,
                        holdsSigner = true,
                        fresh = true,
                        hasReplacement = hasReplacement,
                    )
                assertEquals(IntentAction.UPDATE_FEE, action)
                val (label, tail) =
                    if (hasReplacement) {
                        "Continue new proposal" to "Continue the new proposal and collect 2 fresh approvals."
                    } else {
                        "Propose again" to "Propose again to collect 2 fresh approvals."
                    }
                assertEquals(label, IntentCardText.updateFeeLabel(settled, hasReplacement))
                assertEquals("$lead $tail", note)
            }
        }
    }

    @Test
    fun readySubmits() {
        val ready = intent(IntentState.READY, 2)
        assertEquals(
            IntentAction.SUBMIT,
            MultisigTxText.action(ready, canSign = false, holdsSigner = true, fresh = true).first,
        )
        assertEquals("Ready to submit · 2 of 2", MultisigTxText.status(ready))
    }

    /** A stale version is never signed again; only a fully signed one may retry its own fee. */
    @Test
    fun staleNeverSigns() {
        val moved = intent(IntentState.STALE, 1, StaleReason.NONCE)
        val (action, note) = MultisigTxText.action(moved, canSign = true, holdsSigner = true, fresh = true)
        assertEquals(IntentAction.UPDATE_FEE, action)
        assertEquals(MultisigCopy.actionCreateCurrent, IntentCardText.updateFeeLabel(moved, hasReplacement = false))
        assertFalse(IntentCardText.offersRetry(moved))
        assertEquals(
            "This may already have been sent by another signer. " +
                "This version is out of date — create a new transaction to continue.",
            note,
        )
        assertEquals("Out of date · needs review · 1 of 2", MultisigTxText.status(moved))
        val refused = intent(IntentState.STALE, 2, StaleReason.FEE)
        val (retry, lead) = MultisigTxText.action(refused, canSign = true, holdsSigner = true, fresh = true)
        assertEquals(IntentAction.UPDATE_FEE, retry)
        assertTrue(IntentCardText.offersRetry(refused))
        assertEquals(MultisigCopy.intentsFeeUpdatedReady, updatedNotice(refused))
        assertEquals(MultisigCopy.actionUpdateFee, IntentCardText.updateFeeLabel(refused, hasReplacement = false))
        assertEquals(
            "The network refused this version: the fee rose above what was signed. Update the network fee and " +
                "collect 2 fresh approvals. You can retry this version with its existing 2 approvals if network " +
                "fees fall.",
            lead,
        )
        assertTrue(isOpen(refused))
        assertFalse(isOpen(intent(IntentState.SUBMITTED, 2)))
    }

    /**
     * The card's review (`MultisigIntentReview`): while the chain's signers match, its flags and
     * the state's action; once they moved, or when the review could not be read, nothing to sign
     * or submit and the extension's signers-changed sentence after the flags.
     */
    @Test
    fun signersThatMovedOfferNothing() {
        val flag =
            RiskFlag(
                RiskFlagCode.SELF_TRANSFER,
                "Sending to yourself",
                ReviewText("review.flag.selfTransfer", emptyList()),
            )
        val fresh =
            MultisigIntentReview(
                calls = emptyList(),
                riskFlags = listOf(flag),
                hasFreshAuthority = true,
                privacy = null,
            )
        val moved = fresh.copy(hasFreshAuthority = false)
        val collecting = intent(IntentState.COLLECTING, 1)
        assertEquals(listOf("Sending to yourself"), MultisigTxText.risks(fresh))
        assertEquals(IntentAction.SIGN to null, MultisigTxText.action(collecting, true, true, fresh = true))
        assertEquals(
            listOf(
                "Sending to yourself",
                "The on-chain signers no longer match this transaction. Signing and submission are disabled.",
            ),
            MultisigTxText.risks(moved),
        )
        assertEquals(listOf(MultisigCopy.cardSignersChanged), MultisigTxText.risks(null))
        for (state in listOf(IntentState.COLLECTING, IntentState.READY, IntentState.STALE)) {
            val (action, note) = MultisigTxText.action(intent(state, 2), true, true, fresh = false)
            assertEquals(IntentAction.REVIEW_SIGNERS, action)
            assertEquals(MultisigCopy.noteSignersChanged, note)
            assertEquals(IntentAction.NONE to null, MultisigTxText.action(intent(state, 2), true, true, fresh = null))
        }
    }

    /**
     * The card's label: an open intent whose exact action a stale one froze is the fee-updated
     * version; a stale one is out of date; any other intent is the page title's alone.
     */
    @Test
    fun aFeeRetryIsFeeUpdated() {
        val stale = intent(IntentState.STALE, 0)
        val retry = stale.copy(id = "retry", state = IntentState.COLLECTING)
        val all = listOf(stale, retry)
        assertEquals(MultisigCopy.cardFeeUpdated, intentKicker(retry, all))
        assertEquals(MultisigCopy.staleLabel, intentKicker(stale, all))
        assertEquals(null, intentKicker(retry, listOf(retry)))
        assertEquals("a new nonce is a new action", null, intentKicker(retry.copy(nonce = "0x6"), all))
    }

    /** A stale card continues the fee-updated version once one is stored; that version starts its approvals again. */
    @Test
    fun aStoredFeeUpdateIsContinued() {
        val refused = intent(IntentState.STALE, 2, StaleReason.FEE)
        val (_, note) = MultisigTxText.action(refused, true, true, fresh = true, hasReplacement = true)
        assertEquals(
            MultisigCopy.actionContinueFeeUpdated,
            IntentCardText.updateFeeLabel(refused, hasReplacement = true),
        )
        assertTrue(note!!.startsWith(MultisigCopy.staleFeeRefused + " Continue the fee-updated transaction"))
        val updated = intent(IntentState.COLLECTING, 0)
        val (sign, replaced) = MultisigTxText.action(updated, true, true, fresh = true, isReplacement = true)
        assertEquals(IntentAction.SIGN, sign)
        assertEquals(
            "The network fee was updated, which created a different transaction hash. Approvals from the previous " +
                "attempt cannot authorize this version. 0 of 2 fresh approvals collected.",
            replaced,
        )
        val proof = intent(IntentState.STALE, 1, StaleReason.PROOF)
        assertTrue(
            MultisigTxText.action(proof, true, true, fresh = true).second!!.startsWith(MultisigCopy.staleProofExpired),
        )
    }

    /** The decoded signer change, in the extension's lines. */
    @Test
    fun signerChangeReadsAsExtension() {
        val next = ArgentMultisigConfig(threshold = 2u, signerPublicKeys = listOf("0xa", "0xb", "0xc", "0xd"))
        assertEquals(
            "Threshold · 2 of 3 before → 2 of 4 after",
            IntentCardText.changeThreshold(intent(IntentState.COLLECTING, 0), 3, next),
        )
        assertEquals("Resulting threshold · 2 of 4", IntentCardText.resultingThreshold(next))
        val key = "0x68c3b6ddef0000000000000000000000000000000000000000000000000abcdef"
        val add = IntentCardText.changeLines(ConfigChange.AddSigners(listOf(key), 2u)).single()
        assertEquals("Add 0x68c3b6dd…abcdef", add.text)
        assertEquals(key, add.key)
        assertEquals(MultisigCopy.changeCopyAdd, add.copyLabel)
        assertEquals(emptyList<ChangeLine>(), IntentCardText.changeLines(ConfigChange.ChangeThreshold(1u)))
        assertEquals(
            listOf("Remove 0x2", "Add 0x1"),
            IntentCardText.changeLines(ConfigChange.ReplaceSigner("0x1", "0x2")).map { it.text },
        )
    }

    @Test
    fun namesTrimAndBlankClears() {
        assertEquals("Treasury", multisigNameInput("  Treasury \n"))
        assertEquals(null, multisigNameInput("   "))
        assertEquals(null, multisigNameInput(""))
    }

    @Test
    fun failureCopyIsTheExtensions() {
        assertEquals("This transaction was already sent.", MultisigTxText.failure(MultisigTxFailure.ALREADY_SENT))
        assertEquals(
            "This may already have been sent by another signer. Press again to send it anyway.",
            MultisigTxText.failure(MultisigTxFailure.RESEND_UNCONFIRMED),
        )
        assertEquals(
            "The wallet is locked or unavailable. Unlock it and try again.",
            MultisigTxText.failure(MultisigTxFailure.LOCKED),
        )
        assertEquals(
            "This transaction could not be saved for the signers.",
            MultisigTxText.failure(MultisigTxFailure.NOT_STORED),
        )
        assertEquals(
            "The network refused this version: the fee rose above what was signed.",
            MultisigTxText.failure(MultisigTxFailure.FEE_EXPIRED),
        )
        assertEquals(SendCopy.failureIndeterminate, MultisigTxText.failure(MultisigTxFailure.SUBMISSION_INDETERMINATE))
        assertEquals(SendCopy.failureDefault, MultisigTxText.failure(MultisigTxFailure.NODE_ERROR))
    }

    @Test
    fun shareResultIsTheExtensions() {
        assertEquals("Shared securely with 1 co-signer", shareResult(NostrShareOutcome(1u, 2u, 1u)))
        assertEquals("Shared securely with 3 co-signers", shareResult(NostrShareOutcome(3u, 3u, 3u)))
        val partial =
            assertThrows(CoordinationStore.Refusal::class.java) {
                shareResult(NostrShareOutcome(1u, 1u, 3u))
            }
        assertEquals("Reached 1 of 3 co-signers. Share again to retry the remaining delivery.", partial.message)
        assertEquals(partial.message, describeRefusal(partial))
    }
}
