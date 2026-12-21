package org.bramble.wallet

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyRegistration
import org.bramble.core.PrivacyState
import org.bramble.core.RecoverySelection
import org.bramble.core.WalletCore
import org.bramble.core.supportedNetworks
import org.bramble.wallet.privacy.ActivationStage
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.privacy.Strk20Activation
import org.bramble.wallet.privacy.Strk20ProofDriver
import org.bramble.wallet.privacy.strkFromFri
import org.bramble.wallet.security.DeviceClock
import org.bramble.wallet.send.RpcEndpoint
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.URL
import java.util.UUID

/**
 * Activation end to end against the offline [Strk20Node], twin of the iOS
 * `Strk20ActivationTests`: the real core proves, the review reads the pool fee, and Confirm
 * reaches Registered only when the chain accepts. Nothing leaves the device.
 */
@RunWith(AndroidJUnit4::class)
class Strk20ActivationTest {
    private val mainnet = supportedNetworks().first { it.network == NetworkId.MAINNET }

    private fun activation(
        accepting: Boolean,
        registered: () -> Unit = {},
    ): Strk20Activation {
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
        val node = Strk20Node(FixtureNode(deployed = true, funded = true))
        val rpc: RpcPost = if (accepting) AcceptingNode(node, core, account.id) else node
        val reading =
            PrivacyState(NetworkId.MAINNET, account.id, PrivacyRegistration.UNREGISTERED, emptyList(), FEE, POOL)
        return Strk20Activation(
            prepare = { core.prepareStrk20Registration(account.id) },
            network = mainnet,
            proof = {
                Strk20ProofDriver(RpcEndpoint(mainnet, rpc), NetworkId.MAINNET, {
                    SystemClock.elapsedRealtime().toULong()
                }, node.privacy)
            },
            reading = reading,
            track = {},
            registered = { registered() },
        )
    }

    @Test
    fun reviewQuotesBothFees() {
        val model = activation(accepting = false)
        runBlocking { model.start() }
        val review = (model.stage as ActivationStage.Review).review
        assertNotNull(review.maxFee)
        assertEquals(POOL, review.pool)
        assertEquals("Mainnet", review.network)
        assertTrue(review.canConfirm)
        model.close()
    }

    @Test
    fun refusedBroadcastNeverRegisters() {
        val model = activation(accepting = false)
        runBlocking {
            model.start()
            model.confirm()
        }
        assertTrue("${model.stage}", model.stage is ActivationStage.Failure)
    }

    @Test
    fun acceptedRegistrationRereads() {
        var reread = false
        val model = activation(accepting = true) { reread = true }
        runBlocking {
            model.start()
            model.confirm()
        }
        assertEquals(ActivationStage.Success, model.stage)
        assertTrue(reread)
    }

    @Test
    fun poolFeeReadsAsStrk() {
        assertEquals("0.006 STRK", strkFromFri("0x1550f7dca70000"))
        assertNull(strkFromFri("0x0"))
        assertEquals("0.006 STRK", strkFromFri("6000000000000000"))
    }

    private companion object {
        const val POOL = "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a"
        const val FEE = "0x53444835ec580000"
    }
}

/** [Strk20Node], plus a chain that takes the one invoke and accepts it (the hash the core recorded). */
private class AcceptingNode(
    private val base: Strk20Node,
    private val core: WalletCore,
    private val accountId: String,
) : RpcPost {
    override fun post(
        url: URL,
        body: String,
        write: Boolean,
    ): String {
        val request = JSONObject(body)
        val result =
            when (request.getString("method")) {
                "starknet_addInvokeTransaction" -> {
                    JSONObject().put(
                        "transaction_hash",
                        core.activity(accountId).first().hash,
                    )
                }

                "starknet_getTransactionStatus" -> {
                    JSONObject()
                        .put(
                            "finality_status",
                            "ACCEPTED_ON_L2",
                        ).put("execution_status", "SUCCEEDED")
                }

                else -> {
                    return base.post(url, body, write)
                }
            }
        return JSONObject()
            .put("jsonrpc", "2.0")
            .put("id", request.get("id"))
            .put("result", result)
            .toString()
    }
}
