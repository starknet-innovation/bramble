package org.bramble.wallet.coordination

import org.bramble.core.CoreException
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyRegistration
import org.bramble.core.Strk20CallSetKind
import org.bramble.core.Strk20CallSetOffer
import org.bramble.core.Strk20CallSetReview
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A shared account's private actions, twin of the iOS `MultisigStrk20ActionsTests` rules: the action
 * row, when a card offers Continue, a card's lines and the share result. The core calls themselves
 * (register to the held CallSet, its share, a co-owner's sign, Continue to the prover) are covered on
 * iOS and in wallet-core, which load the native core.
 */
class MultisigStrk20ActionsTest {
    private val all =
        PrivacyCapabilities(canRegister = true, canShield = true, canSendPrivately = false, canUnshield = false)
    private val none =
        PrivacyCapabilities(canRegister = false, canShield = false, canSendPrivately = false, canUnshield = false)
    private val card =
        Strk20CallSetReview(
            "SN_MAIN:0x123:0x1",
            "SN_MAIN:0x123",
            "0x40337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a",
            Strk20CallSetKind.REGISTER,
            null,
            null,
            null,
            2u,
            1u,
            true,
            false,
            null,
            null,
            null,
            false,
            Strk20CallSetOffer.SHARE,
            false,
        )

    @Test
    fun controlFollowsItsKind() {
        val registerOnly = all.copy(canShield = false)
        assertTrue(strk20Writes(Strk20CallSetKind.REGISTER, registerOnly))
        assertFalse(strk20Writes(Strk20CallSetKind.DEPOSIT, registerOnly))
        assertTrue(strk20Writes(Strk20CallSetKind.DEPOSIT, all.copy(canRegister = false)))
        val every = all.copy(canSendPrivately = true, canUnshield = true)
        // A relayed send or unshield also signs a fee withdrawal the card does not show.
        assertFalse(strk20Writes(Strk20CallSetKind.TRANSFER, every))
        assertFalse(strk20Writes(Strk20CallSetKind.WITHDRAW, every))
        assertFalse(strk20Writes(Strk20CallSetKind.REGISTER, none))
    }

    @Test
    fun coOwnerNeverContinues() {
        val received = card.copy(preparedHere = false, signed = 2u, offer = Strk20CallSetOffer.SHARE)
        assertFalse("only the wallet holding the request proves it", strk20Continues(received))
        assertTrue(strk20Continues(received.copy(preparedHere = true)))
    }

    @Test
    fun entriesFollowTheReading() {
        val unregistered = PrivacyReading.Settled(PrivacyRegistration.UNREGISTERED)
        val registered = PrivacyReading.Settled(PrivacyRegistration.REGISTERED)
        assertEquals(listOf(Strk20Busy.Register), strk20Entries(unregistered, all))
        assertEquals(listOf(Strk20Busy.Deposit), strk20Entries(registered, all))
        assertEquals(emptyList<Strk20Busy>(), strk20Entries(PrivacyReading.Loading, all))
        assertEquals(emptyList<Strk20Busy>(), strk20Entries(unregistered, none))
        assertEquals(emptyList<Strk20Busy>(), strk20Entries(registered, none))
    }

    @Test
    fun openRequestHidesItsEntry() {
        val unregistered = PrivacyReading.Settled(PrivacyRegistration.UNREGISTERED)
        val registered = PrivacyReading.Settled(PrivacyRegistration.REGISTERED)
        assertEquals(emptyList<Strk20Busy>(), strk20Entries(unregistered, all, listOf(card)))
        assertEquals(listOf(Strk20Busy.Register), strk20Entries(unregistered, all, listOf(card.copy(submitted = true))))
        val deposit = card.copy(kind = Strk20CallSetKind.DEPOSIT)
        assertEquals(emptyList<Strk20Busy>(), strk20Entries(registered, all, listOf(deposit)))
    }

    @Test
    fun rawReasonReadsTheGenericLine() {
        assertEquals(
            MultisigSetupCopy.strk20PrepareFailed,
            describeStrk20Refusal(CoreException.InvalidInput("invalid STRK20 account intent")),
        )
    }

    @Test
    fun continueNeedsASignedRequest() {
        assertFalse("one signature short of two", strk20Continues(card))
        val ready = card.copy(signed = 2u)
        assertTrue(strk20Continues(ready))
        val proved = ready.copy(proofReady = true)
        assertTrue("proved, not proposed: propose again", strk20Continues(proved))
        assertFalse("its intent is live", strk20Continues(proved, setOf(Strk20CallSetKind.REGISTER)))
        assertFalse("already submitted", strk20Continues(ready.copy(submitted = true)))
        assertFalse("only the wallet holding the request proves it", strk20Continues(ready.copy(preparedHere = false)))
        assertFalse(
            "a relayed send is not continued here",
            strk20Continues(ready.copy(kind = Strk20CallSetKind.TRANSFER)),
        )
    }

    @Test
    fun cardLinesAreTheExtensions() {
        val network =
            NetworkInfo(
                NetworkId.MAINNET,
                "0x534e5f4d41494e",
                "https://voyager.online",
                "Mainnet",
                emptyList(),
                emptyList(),
            )
        assertEquals(
            listOf(
                "Account 0x" + "0".repeat(61) + "123",
                "Network Mainnet",
                "Register this multisig's private balance",
            ),
            MultisigStrk20CardText.lines(card, network, "0x123"),
        )
        // A deposit of a token this network does not bundle has no action line, so it is not signed.
        val unknown = card.copy(kind = Strk20CallSetKind.DEPOSIT, tokenAddress = "0x99", amount = "1")
        assertEquals(null, MultisigStrk20CardText.action(unknown, network, "0x123"))
        assertEquals(2, MultisigStrk20CardText.lines(unknown, network, "0x123").size)
    }

    @Test
    fun shareResultIsTheExtensions() {
        assertEquals("Shared with 2 co-signers.", strk20Shared(2u, 2u))
        val partial = assertThrows(CoordinationStore.Refusal::class.java) { strk20Shared(1u, 2u) }
        assertEquals("Reached 1 of 2 co-signers. Share again to retry the remaining delivery.", partial.message)
    }
}
