package org.bramble.wallet

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
import org.bramble.core.NetworkId
import org.bramble.core.RecoverySelection
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofStep
import org.bramble.core.WalletCore
import org.bramble.core.supportedNetworks
import org.bramble.wallet.privacy.PrivacyCopy
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.privacy.Strk20ProofDriver
import org.bramble.wallet.privacy.strk20Message
import org.bramble.wallet.security.DeviceClock
import org.bramble.wallet.send.RpcEndpoint
import org.bramble.wallet.send.SendDriver
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/**
 * A real registration prepared by the core against the offline [Strk20Node], relayed by
 * [Strk20ProofDriver] to its review and quoted by the send plan on the same endpoint. Twin of the
 * iOS `Strk20ProofDriverTests`; nothing leaves the device and nothing is signed.
 */
@RunWith(AndroidJUnit4::class)
class Strk20ProofDriverTest {
    private val mainnet = supportedNetworks().first { it.network == NetworkId.MAINNET }

    private fun core(): Pair<WalletCore, String> {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.cacheDir, UUID.randomUUID().toString()).absolutePath
        val core = WalletCore(dir, DeviceClock(context.contentResolver))
        core.importWallet(PublicWallet.PASSPHRASE, PublicWallet.PHRASE)
        val first = RecoverySelection(AccountFamily.OPEN_ZEPPELIN, 0u, null)
        core.restoreRecoveredAccounts(NetworkId.MAINNET, listOf(first))
        // v0.20.0 gates registration on the capabilities, which a release core ships off.
        PrivacyWrites.apply(core, force = true)
        return core to requireNotNull(core.ensureNetworkAccount(NetworkId.MAINNET)).id
    }

    private fun driver(node: Strk20Node) =
        Strk20ProofDriver(
            RpcEndpoint(mainnet, node),
            NetworkId.MAINNET,
            { SystemClock.elapsedRealtime().toULong() },
            node.privacy,
        )

    @Test
    fun registrationReachesReview() {
        val (core, account) = core()
        val base = FixtureNode(deployed = true, funded = true)
        val node = Strk20Node(base)
        val driver = driver(node)
        val step = runBlocking { driver.prepare(core.prepareStrk20Registration(account)) }
        val plan = requireNotNull((step as? Strk20ProofStep.Review)?.plan) { "a registration ends at its review" }
        val review = runBlocking { SendDriver(plan, driver.endpoint).run(StepReply.Start) }
        assertTrue(review is SendStep.Review)
        assertNotNull(plan.currentReview()?.fee)
        assertTrue(node.posts.any { it.endsWith("/prover") })
        assertEquals(0, base.writes.get())
        plan.cancel()
    }

    @Test
    fun registeredIsRefused() {
        val (core, account) = core()
        val node = Strk20Node(FixtureNode(deployed = true, funded = true), registered = true)
        try {
            runBlocking { driver(node).prepare(core.prepareStrk20Registration(account)) }
            fail("a registered account cannot register again")
        } catch (expected: Strk20ProofException.AlreadyRegistered) {
            assertTrue(node.posts.none { it.endsWith("/prover") })
        }
    }

    @Test
    fun otherWalletRegistrationRefused() {
        val (core, account) = core()
        // An owner other than this account: the pool answers its key with someone else's.
        val node = Strk20Node(FixtureNode(deployed = true, funded = true), owner = "0x1")
        try {
            runBlocking { driver(node).prepare(core.prepareStrk20Registration(account)) }
            fail("another wallet's registration is refused")
        } catch (expected: Strk20ProofException.OtherWallet) {
            assertTrue(node.posts.isEmpty())
            assertEquals(PrivacyCopy.otherWalletAction, strk20Message(expected))
        }
    }
}
