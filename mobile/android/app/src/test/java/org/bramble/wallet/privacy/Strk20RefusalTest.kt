package org.bramble.wallet.privacy

import org.bramble.core.PrivacyException
import org.bramble.core.SendAmountError
import org.bramble.core.SendException
import org.bramble.core.Strk20MaturityException
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20SpendException
import org.bramble.wallet.errors.FriendlyErrorRules
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.send.SendCopy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Refusals read the extension's catalog copy, nested ones included (twin of the iOS test). */
class Strk20RefusalTest {
    @Test
    fun strandedOffersNoRetry() {
        val stranded = Strk20ProofException.Maturity(Strk20MaturityException.Stranded())
        assertTrue(strk20Message(stranded).contains("Unlock private transactions"))
        assertFalse(strk20Retries(stranded))
        val unresolved = Strk20ProofException.Maturity(Strk20MaturityException.Unresolved())
        assertTrue(strk20Retries(unresolved))
        assertNotEquals(strk20Message(unresolved), strk20Message(stranded))
    }

    @Test
    fun nestedRefusalsReadCopy() {
        val privacyLocked = strk20Message(Strk20ProofException.Privacy(PrivacyException.Locked()))
        assertEquals(privacyLocked, strk20Message(Strk20ProofException.Send(SendException.Locked())))
        val ledger = strk20Message(Strk20ProofException.Privacy(PrivacyException.LedgerAccount()))
        assertNotEquals(FriendlyErrorRules.unexpectedFallback, ledger)
        val amount = Strk20ProofException.InvalidShieldAmount(SendAmountError.TOO_MANY_DECIMALS)
        assertEquals(SendCopy.amountTooManyDecimals, strk20Message(amount))
        val changed = strk20Message(Strk20ProofException.ShieldChanged())
        assertEquals("Private balances changed. Review the shield again.", changed)
    }

    @Test
    fun spendRefusalsReadCopy() {
        val recipient = rawStrk20Spend(Strk20SpendException.RecipientUnregistered(), unshield = false)
        assertEquals("That recipient hasn't activated private balances.", friendlyError(recipient.orEmpty()))
        val quote = rawStrk20Spend(Strk20SpendException.InvalidQuote(), unshield = true)
        assertEquals("Couldn't prepare unshielding. Try again.", friendlyError(quote.orEmpty()))
        assertEquals(SendCopy.poisonedBlock, rawStrk20Spend(Strk20SpendException.PoisonedRecipient(), unshield = false))
    }
}
