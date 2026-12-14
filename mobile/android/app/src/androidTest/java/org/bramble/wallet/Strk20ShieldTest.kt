package org.bramble.wallet

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
import org.bramble.core.NetworkId
import org.bramble.core.RecoverySelection
import org.bramble.core.WalletCore
import org.bramble.core.supportedNetworks
import org.bramble.wallet.privacy.PrivacyCopy
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.privacy.ShieldStage
import org.bramble.wallet.privacy.Strk20ProofDriver
import org.bramble.wallet.privacy.Strk20Shield
import org.bramble.wallet.privacy.strkFromFri
import org.bramble.wallet.security.DeviceClock
import org.bramble.wallet.send.RpcEndpoint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/**
 * A self-paid shield against the offline [Strk20Node], twin of the iOS `Strk20ShieldTests`: the
 * real core proves it, the shield plan's checks and quote run on the same node, and nothing is
 * broadcast.
 */
@RunWith(AndroidJUnit4::class)
class Strk20ShieldTest {
    private val mainnet = supportedNetworks().first { it.network == NetworkId.MAINNET }

    private fun shield(
        registered: Boolean,
        owner: String? = null,
    ): Strk20Shield {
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
        val node = Strk20Node(FixtureNode(deployed = true, funded = true), registered = registered, owner = owner)
        val token = mainnet.tokens.first { it.symbol == "STRK" }
        return Strk20Shield(
            token,
            prepare = { amount -> core.prepareStrk20Shield(account.id, token.address, amount, null) },
            proof = {
                Strk20ProofDriver(RpcEndpoint(mainnet, node), NetworkId.MAINNET, {
                    SystemClock.elapsedRealtime().toULong()
                }, node.privacy)
            },
            track = {},
            shielded = {},
        ).apply { amount = "1" }
    }

    @Test
    fun firstShieldReachesReview() {
        val model = shield(registered = false)
        runBlocking { model.review() }
        val review = (model.stage as? ShieldStage.Review)?.review
        assertNotNull("${model.stage}", review)
        assertTrue(review!!.activates)
        assertTrue(review.toSelf)
        assertEquals("STRK", review.tokenSymbol)
        assertNotNull(review.transaction.fee)
        assertEquals("6 STRK", strkFromFri(review.poolFeeFri))
        model.close()
    }

    @Test
    fun refusedBroadcastNeverShields() {
        val model = shield(registered = false)
        runBlocking {
            model.review()
            model.confirm()
        }
        assertTrue("${model.stage}", model.stage is ShieldStage.Failure)
    }

    @Test
    fun foreignPoolKeyIsRefused() {
        // Another owner: the pool answers this account's key with someone else's.
        val model = shield(registered = false, owner = "0x1")
        runBlocking { model.review() }
        val stage = model.stage
        assertTrue("$stage", stage is ShieldStage.Failure && !stage.unknown)
        assertEquals(PrivacyCopy.otherWalletAction, (stage as ShieldStage.Failure).message)
    }

    @Test
    fun badAmountIsRefused() {
        val model = shield(registered = false).apply { amount = "abc" }
        runBlocking { model.review() }
        assertTrue("${model.stage}", model.stage is ShieldStage.Failure)
    }
}
