package org.bramble.wallet.coordination

import org.bramble.core.CoreException
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyRegistration
import org.bramble.core.Strk20CallSetChange
import org.bramble.core.Strk20CallSetKind
import org.bramble.core.Strk20CallSetOffer
import org.bramble.core.Strk20CallSetReview
import org.bramble.core.TokenConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A shared account's private actions, twin of the iOS `MultisigStrk20ActionsTests` and
 * `MultisigStrk20SpendTests` rules: the action row (Transfer and Withdraw included), when a card
 * offers Continue, a card's controls gated on the relay fee being shown, a card's lines and title,
 * token units, and the share result. The fee line's amount is formatted by the native core, so its
 * text is pinned on iOS. The core calls themselves
 * (register to the held CallSet, its share, a co-owner's sign, Continue to the prover) are covered on
 * iOS and in wallet-core, which load the native core.
 */
class MultisigStrk20ActionsTest {
    private val all =
        PrivacyCapabilities(canRegister = true, canShield = true, canSendPrivately = false, canUnshield = false)
    private val none =
        PrivacyCapabilities(canRegister = false, canShield = false, canSendPrivately = false, canUnshield = false)

    /** Mainnet with no bundled tokens, so no amount is formatted (that needs the native core). */
    private val mainnet =
        NetworkInfo(
            NetworkId.MAINNET,
            "0x534e5f4d41494e",
            "https://voyager.online",
            "Mainnet",
            emptyList(),
            emptyList(),
        )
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
            null,
            emptyList(),
        )

    @Test
    fun controlFollowsItsKind() {
        val writes = { kind: Strk20CallSetKind, capabilities: PrivacyCapabilities ->
            strk20Writes(card.copy(kind = kind), capabilities, emptyList())
        }
        val registerOnly = all.copy(canShield = false)
        assertTrue(writes(Strk20CallSetKind.REGISTER, registerOnly))
        assertFalse(writes(Strk20CallSetKind.DEPOSIT, registerOnly))
        assertTrue(writes(Strk20CallSetKind.DEPOSIT, all.copy(canRegister = false)))
        val every = all.copy(canSendPrivately = true, canUnshield = true)
        // A relayed send or unshield also signs a fee withdrawal; without it on the card, no control.
        assertFalse(writes(Strk20CallSetKind.TRANSFER, every))
        assertFalse(writes(Strk20CallSetKind.WITHDRAW, every))
        val unbundledFee =
            card.copy(
                kind = Strk20CallSetKind.TRANSFER,
                feeTokenAddress = "0x5ec0e7",
                feeAmount = "6",
                feeRecipient = "0x789",
            )
        assertFalse("a fee this network cannot name is not shown", strk20Writes(unbundledFee, every, emptyList()))
        assertFalse(writes(Strk20CallSetKind.REGISTER, none))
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
        val linked = proved.copy(proposedIntentId = "i1")
        assertFalse("its intent is live", strk20Continues(linked, setOf("i1")))
        assertTrue("its intent went stale: propose again", strk20Continues(linked, setOf("i2")))
        assertFalse("already submitted", strk20Continues(ready.copy(submitted = true)))
        assertFalse("only the wallet holding the request proves it", strk20Continues(ready.copy(preparedHere = false)))
        val relay = ready.copy(kind = Strk20CallSetKind.TRANSFER)
        assertTrue("a relayed send proves", strk20Continues(relay))
        assertFalse("proved: its card offers Send, never a proposal", strk20Continues(relay.copy(proofReady = true)))
    }

    @Test
    fun cardLinesAreTheExtensions() {
        val network = mainnet
        assertEquals(
            listOf(
                "Account 0x" + "0".repeat(61) + "123",
                "Network Mainnet",
                "Register this multisig's private balance",
            ),
            MultisigStrk20CardText.lines(card, network, emptyList(), "0x123"),
        )
        // A deposit of a token the wallet does not track has no action line, so it is not signed.
        val unknown = card.copy(kind = Strk20CallSetKind.DEPOSIT, tokenAddress = "0x99", amount = "1")
        assertEquals(null, MultisigStrk20CardText.action(unknown, emptyList(), "0x123"))
        assertEquals(2, MultisigStrk20CardText.lines(unknown, network, emptyList(), "0x123").size)
    }

    /**
     * The extension's review scope is the tracked tokens (`multisigStrk20ReviewScope`): a custom
     * token the deposit form offers is the one a card's amount and its review again are read in,
     * matched at any felt width. Its formatted line needs the native core, so iOS pins the text.
     */
    @Test
    fun customTrackedTokenNamesCard() {
        val custom = TokenConfig("SN_MAIN:0x5ec0e7", NetworkId.MAINNET, "0x5ec0e7", "CSTM", "Custom", 6u)
        val tracked = listOf(custom)
        assertEquals(custom, MultisigStrk20CardText.token(MultisigStrk20CardText.padded("0x5EC0E7"), tracked))
        assertEquals(null, MultisigStrk20CardText.token("0x5ec0e7", emptyList()))
        assertEquals(null, MultisigStrk20CardText.token(null, tracked))
    }

    @Test
    fun discardUntilSubmittedOrLive() {
        assertTrue(strk20Discards(card))
        val linked = card.copy(proposedIntentId = "i1")
        assertFalse("its intent is live", strk20Discards(linked, setOf("i1")))
        assertTrue("its intent went stale", strk20Discards(linked, setOf("i2")))
        assertFalse("the relay accepted it", strk20Discards(card.copy(submitted = true)))
        assertEquals(emptySet<String>(), strk20LiveIntents(emptyList()))
    }

    @Test
    fun undecodedChangeIsNull() {
        assertEquals(emptyList<String>(), MultisigStrk20CardText.change(card, emptyList()))
        val unknown = card.copy(change = listOf(Strk20CallSetChange("0x99", "1")))
        assertEquals(listOf(null), MultisigStrk20CardText.change(unknown, emptyList()))
    }

    @Test
    fun relayCardsTitle() {
        assertEquals("Privacy pool · compile_actions", MultisigStrk20CardText.title(card))
        assertEquals(
            "Privacy pool · apply_actions",
            MultisigStrk20CardText.title(card.copy(kind = Strk20CallSetKind.WITHDRAW, offer = Strk20CallSetOffer.SEND)),
        )
    }

    @Test
    fun registeredOffersSpendEntries() {
        val registered = PrivacyReading.Settled(PrivacyRegistration.REGISTERED)
        val every = all.copy(canSendPrivately = true, canUnshield = true)
        assertEquals(
            listOf(Strk20Busy.Deposit, Strk20Busy.Transfer, Strk20Busy.Withdraw),
            strk20Entries(registered, every),
        )
        val open = card.copy(kind = Strk20CallSetKind.TRANSFER)
        assertEquals(listOf(Strk20Busy.Deposit, Strk20Busy.Withdraw), strk20Entries(registered, every, listOf(open)))
        assertEquals(listOf(Strk20Busy.Transfer), strk20Entries(registered, none.copy(canSendPrivately = true)))
    }

    @Test
    fun shareResultIsTheExtensions() {
        assertEquals("Shared with 2 co-signers.", strk20Shared(2u, 2u))
        val partial = assertThrows(CoordinationStore.Refusal::class.java) { strk20Shared(1u, 2u) }
        assertEquals("Reached 1 of 2 co-signers. Share again to retry the remaining delivery.", partial.message)
    }
}
