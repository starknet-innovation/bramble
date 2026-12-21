package org.bramble.wallet

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.bramble.core.AccountFamily
import org.bramble.core.HttpOutcome
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyReply
import org.bramble.core.RecoverySelection
import org.bramble.core.Strk20CallSetPreparation
import org.bramble.core.Strk20Progress
import org.bramble.core.Strk20SpendException
import org.bramble.core.Strk20SpendKind
import org.bramble.core.Strk20SpendReview
import org.bramble.core.Strk20SpendSessionInterface
import org.bramble.core.Strk20SpendStep
import org.bramble.core.WalletCore
import org.bramble.core.supportedNetworks
import org.bramble.wallet.portfolio.PortfolioTransport
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.privacy.SpendStage
import org.bramble.wallet.privacy.Strk20ProofDriver
import org.bramble.wallet.privacy.Strk20Spend
import org.bramble.wallet.security.DeviceClock
import org.bramble.wallet.send.RpcEndpoint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/**
 * A private send and an unshield against the offline [Strk20Node], twin of the iOS
 * `Strk20SpendTests`: the real core reads the private balance, quotes the relay and freezes the
 * review. Price reads go unanswered, so the fee stays in STRK; nothing is broadcast.
 */
@RunWith(AndroidJUnit4::class)
class Strk20SpendTest {
    private val mainnet = supportedNetworks().first { it.network == NetworkId.MAINNET }

    /** A price read that never reaches the network. */
    private object Unanswered : PortfolioTransport {
        override suspend fun perform(request: org.bramble.core.HttpRequest): HttpOutcome =
            HttpOutcome(0u, null, null, false)
    }

    /** Stands in for the store's scope, which outlives the screen. */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private fun spend(registered: Boolean = true): Strk20Spend {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val core =
            WalletCore(
                File(context.cacheDir, UUID.randomUUID().toString()).absolutePath,
                DeviceClock(context.contentResolver),
            )
        // The core enforces the STRK20 capabilities itself: turn every write on, as the DEBUG switch does.
        PrivacyWrites.apply(core, force = true)
        core.importWallet(PublicWallet.PASSPHRASE, PublicWallet.PHRASE)
        core.restoreRecoveredAccounts(
            NetworkId.MAINNET,
            listOf(RecoverySelection(AccountFamily.OPEN_ZEPPELIN, 0u, null)),
        )
        val account = requireNotNull(core.ensureNetworkAccount(NetworkId.MAINNET))
        val node =
            Strk20Node(
                FixtureNode(deployed = true, funded = true),
                owner = account.address.takeIf { registered },
            )
        val token = mainnet.tokens.first { it.symbol == "STRK" }
        return Strk20Spend(
            token,
            account.address,
            scope,
            prepare = { amount, recipient, toPublic ->
                if (toPublic) {
                    core.prepareStrk20Unshield(account.id, token.address, amount, recipient)
                } else {
                    core.prepareStrk20PrivateSend(account.id, token.address, amount, recipient)
                }
            },
            proof = {
                Strk20ProofDriver(
                    RpcEndpoint(mainnet, node),
                    NetworkId.MAINNET,
                    { SystemClock.elapsedRealtime().toULong() },
                    node.privacy,
                    http = Unanswered,
                )
            },
            spent = {},
        ).apply { amount = "1" }
    }

    @Test
    fun unshieldReachesReview() {
        val model = spend()
        assertTrue(model.unshields)
        runBlocking { model.review() }
        val review = (model.stage as? SpendStage.Review)?.review
        assertNotNull("${model.stage}", review)
        assertEquals(Strk20SpendKind.UNSHIELD, review!!.kind)
        assertTrue(review.withdrawalIsPublic)
        assertEquals("1", review.amount)
        assertEquals("STRK", review.feeSymbol)
        assertEquals("6", review.feeAmount)
        assertFalse(review.feeRevealsSentAsset)
        model.close()
    }

    @Test
    fun privateSendReachesReview() {
        val model =
            spend().apply {
                toPublic = false
                recipient = "0x123"
            }
        assertFalse(model.unshields)
        runBlocking { model.review() }
        val review = (model.stage as? SpendStage.Review)?.review
        assertNotNull("${model.stage}", review)
        assertEquals(Strk20SpendKind.PRIVATE_SEND, review!!.kind)
        assertTrue(review.feeRevealsSentAsset)
        model.close()
    }

    @Test
    fun unregisteredSenderIsRefused() {
        val model = spend(registered = false)
        runBlocking { model.review() }
        val stage = model.stage
        assertTrue("$stage", stage is SpendStage.Failure && !stage.unknown)
    }

    @Test
    fun confirmIsSingleUse() {
        val model = spend()
        runBlocking {
            model.review()
            assertTrue("${model.stage}", model.stage is SpendStage.Review)
            model.confirm()
            // The review is gone: a second tap does nothing.
            val after = model.stage
            model.confirm()
            assertEquals(after, model.stage)
        }
        // The offline prover is not bound to the reviewed action, so the core refuses it.
        val stage = model.stage
        assertTrue("$stage", stage is SpendStage.Failure && !stage.unknown)
    }

    /**
     * The screen leaving mid-relay (back, a lock, rotation) must not abort the handed-off write:
     * the relay's answer still reaches the core, which settles it, and nothing cancels the session.
     */
    @Test
    fun leavingMidRelaySettles() {
        val token = mainnet.tokens.first { it.symbol == "STRK" }
        val session = HandedOff(token.address, token.symbol)
        val posted = CompletableDeferred<Unit>()
        val released = CompletableDeferred<Unit>()
        var settled = false
        val node = FixtureNode(deployed = true, funded = true)
        val model =
            Strk20Spend(
                token,
                session.review.recipient,
                scope,
                prepare = { _, _, _ -> session },
                proof = {
                    Strk20ProofDriver(
                        RpcEndpoint(mainnet, node),
                        NetworkId.MAINNET,
                        { SystemClock.elapsedRealtime().toULong() },
                        { _, _, _, _ ->
                            posted.complete(Unit)
                            released.await()
                            200 to """{"jsonrpc":"2.0","id":1,"result":{"transaction_hash":"0xabc"}}""".toByteArray()
                        },
                        http = Unanswered,
                    )
                },
                spent = { settled = true },
            )
        runBlocking {
            model.review()
            assertTrue("${model.stage}", model.stage is SpendStage.Review)
            model.submit()
            posted.await()
            model.close()
            released.complete(Unit)
            withTimeout(SETTLE_MS) { while (model.stage == SpendStage.Working) delay(POLL_MS) }
        }
        assertEquals(SpendStage.Submitted("0xabc"), model.stage)
        assertTrue(session.settled)
        assertFalse(session.cancelled)
        assertTrue(settled)
    }

    private companion object {
        const val SETTLE_MS = 5_000L
        const val POLL_MS = 10L
    }
}

/** A spend session that reviews at once, hands off one relay write at Confirm, and settles it. */
private class HandedOff(
    token: String,
    symbol: String,
) : Strk20SpendSessionInterface {
    val review =
        Strk20SpendReview(
            "mainnet:0x1",
            Strk20SpendKind.UNSHIELD,
            "0x1",
            token,
            symbol,
            "1",
            "0x789",
            token,
            symbol,
            "6",
            withdrawalIsPublic = true,
            feeRevealsSentAsset = false,
            expiresAtMs = ULong.MAX_VALUE,
        )

    @Volatile var settled = false

    @Volatile var cancelled = false

    override fun advance(reply: PrivacyReply): Strk20SpendStep {
        if (reply is PrivacyReply.Start) return Strk20SpendStep.Review(review)
        settled = true
        return Strk20SpendStep.Submitted("0xabc")
    }

    override fun confirm(unixMs: ULong): Strk20SpendStep =
        Strk20SpendStep.RelayExecute(
            1uL,
            "https://wallet.nodes.starknet.org/api/strk20/paymaster",
            "{}".toByteArray(),
            ULong.MAX_VALUE,
            1_024uL,
        )

    override fun progress(): Strk20Progress? = null

    override fun confirmMultisig(): Strk20CallSetPreparation = throw Strk20SpendException.ReviewChanged()

    override fun cancel(): Boolean {
        cancelled = true
        return true
    }
}
