package org.bramble.wallet.ui.wallet

import org.bramble.core.ReadOnlyReason
import org.bramble.core.RecoveryReview
import org.bramble.core.RecoveryStage
import org.bramble.core.RecoveryState
import org.bramble.core.RecoveryStep
import org.bramble.core.ReplacedEscape
import org.bramble.core.Signability
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.send.submittedMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The read-only flag and its confirmation against the extension's `readOnlyNotice` and
 * `recoveryConfirmCopy` (`recovery-view.ts`), twin of the iOS `RecoveryNoticeTests`: each branch in
 * its order, the step the action starts, the confirmation per step, and the UTC instant and fee
 * formats.
 */
class RecoveryNoticeTest {
    private val readyAt = 1_760_086_400uL // 10/10/25 at 08h53 UTC
    private val expiresAt = 1_760_172_800uL // 11/10/25 at 08h53 UTC
    private val fee = "12080340001866240"

    private fun verdict(
        reason: ReadOnlyReason,
        stage: RecoveryStage? = null,
        pendingUntil: ULong? = null,
        expiresAt: ULong? = null,
        recovery: Boolean = true,
    ) = Signability(
        true,
        reason,
        if (recovery) RecoveryState(86_400uL, expiresAt, pendingUntil, stage) else null,
    )

    private fun review(
        step: RecoveryStep,
        expires: ULong? = null,
        replaces: ReplacedEscape? = null,
    ) = RecoveryReview(step, readyAt, expires, replaces, null, fee)

    @Test
    fun signingAccountHasNoFlag() {
        assertNull(recoveryNotice(null, false))
        assertNull(recoveryNotice(Signability(false, null, null), false))
        assertNull(recoveryStep(null, false))
    }

    @Test
    fun undeployedBraavos() {
        val flag = recoveryNotice(verdict(ReadOnlyReason.UNDEPLOYED, recovery = false), false)
        assertEquals(
            RecoveryNoticeContent(
                BrambleIconName.ROCKET,
                "Not deployed",
                "Deploy this account first (Settings → Deploy account).",
                null,
            ),
            flag,
        )
    }

    @Test
    fun ledgerIsToldUnavailable() {
        val guardian = recoveryNotice(verdict(ReadOnlyReason.GUARDIAN), true)
        assertEquals("Read only", guardian?.title)
        assertEquals("Removing the guardian isn't available for Ledger accounts.", guardian?.detail)
        assertNull(guardian?.action)
        assertEquals(
            "Removing 2FA isn't available for Ledger accounts.",
            recoveryNotice(verdict(ReadOnlyReason.STRONG_SIGNER), true)?.detail,
        )
        assertNull(recoveryStep(verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.READY, expiresAt = expiresAt), true))
        assertNull(recoveryStep(verdict(ReadOnlyReason.STRONG_SIGNER, recovery = false), true))
    }

    @Test
    fun backupGuardianOffersNothing() {
        val backup = recoveryNotice(verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.BACKUP_GUARDIAN), false)
        assertEquals(
            "This account has a backup guardian, so the recovery phrase can't remove its guardian.",
            backup?.detail,
        )
        assertNull(backup?.action)
        assertEquals(
            "Couldn't check this account's backup guardian, so recovery isn't offered. Try again later.",
            recoveryNotice(verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.BACKUP_UNKNOWN), false)?.detail,
        )
        assertNull(recoveryStep(verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.BACKUP_UNKNOWN), false))
    }

    @Test
    fun aReadyRemovalCompletes() {
        val ready = verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.READY, expiresAt = expiresAt)
        assertEquals(
            "Guardian removal is ready. Complete it before 11/10/25 at 08h53 UTC.",
            recoveryNotice(ready, false)?.detail,
        )
        assertEquals("Complete recovery", recoveryNotice(ready, false)?.action)
        assertEquals(RecoveryStep.GUARDIAN_COMPLETE, recoveryStep(ready, false))
    }

    @Test
    fun expiredOrReplacedStartsAgain() {
        val expired = verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.EXPIRED, expiresAt = expiresAt)
        assertEquals(
            "The last guardian removal expired on 11/10/25 at 08h53 UTC without being completed.",
            recoveryNotice(expired, false)?.detail,
        )
        assertEquals("Recover account", recoveryNotice(expired, false)?.action)
        assertEquals(RecoveryStep.GUARDIAN_START, recoveryStep(expired, false))
        val owner = verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.OWNER_ESCAPE)
        assertEquals("Your guardian has started replacing this account's key.", recoveryNotice(owner, false)?.detail)
        assertEquals(RecoveryStep.GUARDIAN_START, recoveryStep(owner, false))
        val change = verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.GUARDIAN_CHANGE)
        assertEquals(
            "A change to a new guardian, started with this account's key, is pending.",
            recoveryNotice(change, false)?.detail,
        )
        assertEquals("Recover account", recoveryNotice(change, false)?.action)
    }

    @Test
    fun runningRemovalShowsWindow() {
        val pending = verdict(ReadOnlyReason.GUARDIAN, RecoveryStage.PENDING, readyAt, expiresAt)
        assertEquals(
            "Removing the guardian — you can complete it after 10/10/25 at 08h53 UTC, until 11/10/25 at 08h53 UTC. " +
                "Cancelling needs this account's key and your guardian together, in Ready.",
            recoveryNotice(pending, false)?.detail,
        )
        assertNull(recoveryNotice(pending, false)?.action)
        val braavos = verdict(ReadOnlyReason.STRONG_SIGNER, pendingUntil = readyAt)
        assertEquals(
            "Removing 2FA — usable on 10/10/25 at 08h53 UTC. Your Braavos device can still stop this.",
            recoveryNotice(braavos, false)?.detail,
        )
        assertNull(recoveryStep(braavos, false))
    }

    @Test
    fun idleRestrictionOffersRecovery() {
        val guardian = verdict(ReadOnlyReason.GUARDIAN, recovery = false)
        assertEquals("Recover account", recoveryNotice(guardian, false)?.action)
        assertNull(recoveryNotice(guardian, false)?.detail)
        assertEquals(RecoveryStep.GUARDIAN_START, recoveryStep(guardian, false))
        val twoFactor = verdict(ReadOnlyReason.STRONG_SIGNER)
        assertEquals("Recover account", recoveryNotice(twoFactor, false)?.action)
        assertEquals(RecoveryStep.TWO_FACTOR, recoveryStep(twoFactor, false))
    }

    @Test
    fun unrecoverableIsReadOnly() {
        for (reason in listOf(
            ReadOnlyReason.BRAAVOS,
            ReadOnlyReason.OWNER_CHANGED,
            ReadOnlyReason.OWNER_TYPE,
            ReadOnlyReason.RELEASE,
        )) {
            val flag = recoveryNotice(verdict(reason, recovery = false), false)
            assertEquals("Read only", flag?.title)
            assertNull(flag?.detail)
            assertNull(flag?.action)
            assertNull(recoveryStep(verdict(reason, recovery = false), false))
        }
    }

    @Test
    fun theConfirmationStatesEachStep() {
        val start = recoveryConfirmCopy(review(RecoveryStep.GUARDIAN_START, expiresAt, ReplacedEscape.OWNER_ESCAPE))
        assertEquals("Remove the guardian from this account?", start.title)
        assertEquals(
            "Your guardian has started replacing this account's key. " +
                "Continuing cancels that change. If you asked for it, don't continue.",
            start.warning,
        )
        assertEquals(
            listOf(
                "This starts removing the guardian. " +
                    "Once it is removed, your recovery phrase alone controls the account.",
                "You can complete the removal after 10/10/25 at 08h53 UTC, until 11/10/25 at 08h53 UTC. " +
                    "After that, it expires.",
                "Cancelling needs this account's key and your guardian together, in Ready.",
                "Maximum network fee: 0.01208 STRK",
            ),
            start.lines,
        )
        assertEquals("Start removal", start.confirm)
        val noWindow = recoveryConfirmCopy(review(RecoveryStep.GUARDIAN_START, null, ReplacedEscape.GUARDIAN_CHANGE))
        assertEquals("You can complete the removal after 10/10/25 at 08h53 UTC.", noWindow.lines[1])
        assertEquals(true, noWindow.warning?.startsWith("A change to a new guardian"))
        val complete = recoveryConfirmCopy(review(RecoveryStep.GUARDIAN_COMPLETE, expiresAt))
        assertEquals("Complete guardian removal?", complete.title)
        assertNull(complete.warning)
        assertEquals(2, complete.lines.size)
        assertEquals("Remove guardian", complete.confirm)
        val braavos = recoveryConfirmCopy(review(RecoveryStep.TWO_FACTOR))
        assertEquals("Remove 2FA from this account?", braavos.title)
        assertEquals(
            "Takes effect after 10/10/25 at 08h53 UTC. Until then, you can cancel it from your Braavos device.",
            braavos.lines[1],
        )
        assertEquals("Remove 2FA", braavos.confirm)
    }

    @Test
    fun instantsAreUtcFloored() {
        assertEquals("09/10/25 at 08h54 UTC", recoveryInstant(1_760_000_059uL))
        assertEquals("01/01/70 at 00h00 UTC", recoveryInstant(0uL))
    }

    @Test
    fun theFeeIsTruncatedLikeFormatFri() {
        assertEquals("0.01208 STRK", strkFromFriTruncated("12080340001866240"))
        assertEquals("1.999999 STRK", strkFromFriTruncated("1999999999999999999"))
        assertEquals("1 STRK", strkFromFriTruncated("1000000000000000000"))
        assertEquals("0 STRK", strkFromFriTruncated("0"))
        assertEquals("not a fee", strkFromFriTruncated("not a fee"))
    }

    @Test
    fun theSuccessToastNamesTheStep() {
        assertEquals("2FA removal started.", submittedMessage(review(RecoveryStep.TWO_FACTOR)))
        assertEquals("Guardian removed.", submittedMessage(review(RecoveryStep.GUARDIAN_COMPLETE)))
        assertEquals("Guardian removal started.", submittedMessage(review(RecoveryStep.GUARDIAN_START)))
    }

    @Test
    fun outOfRangeInstantIsClamped() {
        // Past the last formattable second (year 999,999,999) the chain's value is clamped, never thrown.
        assertEquals("31/12/99 at 23h59 UTC", recoveryInstant(ULong.MAX_VALUE))
        assertEquals("31/12/99 at 23h59 UTC", recoveryInstant(100_000_000_000_000_000uL))
    }
}
