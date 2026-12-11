package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.bramble.core.AccountFamily
import org.bramble.core.AccountRecord
import org.bramble.core.Ladder
import org.bramble.core.NetworkId
import org.bramble.core.RecoverySelection
import org.bramble.core.RecoveryStep
import org.bramble.core.ReplacedEscape
import org.bramble.core.SendException
import org.bramble.core.StepReply
import org.bramble.core.TransferPlan
import org.bramble.core.WalletCore
import org.bramble.core.supportedNetworks
import org.bramble.wallet.security.DeviceClock
import org.bramble.wallet.send.RecoveryFlowModel
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.math.BigInteger
import java.util.UUID

/**
 * The recovery action's model over the real core, twin of the iOS `RecoveryFlowModelTests`: the
 * published phrase's Ready account reviews a guardian removal against the extension's recorded
 * node (`extension-account-recovery.jsonl`), arming with the extension's maximum fee; a refused
 * review shows the extension's sentence; the other family's step is refused before any plan; and
 * the armed confirmation disarms itself, closing the plan. Writes are refused: nothing is broadcast.
 */
@RunWith(AndroidJUnit4::class)
class RecoveryFlowTest {
    private val sepolia = supportedNetworks().first { it.network == NetworkId.SEPOLIA }

    /** Runs the confirmation's expiry. */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /** Answers each read with the extension's reply to the same method and entry point. */
    private class RecordedNode(
        private val requests: List<JSONObject>,
    ) : RpcPost {
        override fun post(
            url: java.net.URL,
            body: String,
            write: Boolean,
        ): String {
            if (write) throw IOException("writes are refused")
            val request = JSONObject(body)
            val method = request.getString("method")
            val params = request.optJSONObject("params")
            val reply =
                if (method == "starknet_chainId") {
                    JSONObject().put("result", "0x534e5f5345504f4c4941")
                } else {
                    val same =
                        requests.filter {
                            it.getString("method") == method &&
                                selector(it.optJSONObject("params")) == selector(params)
                        }
                    val block = params?.opt("block_id")?.toString()
                    val exchange =
                        same.firstOrNull { it.optJSONObject("params")?.opt("block_id")?.toString() == block }
                            ?: same.firstOrNull()
                            ?: throw IOException("the extension made no $method")
                    JSONObject(exchange.getJSONObject("reply").toString())
                }
            return reply.put("jsonrpc", "2.0").put("id", request.get("id")).toString()
        }

        private fun selector(params: JSONObject?): BigInteger? =
            params
                ?.optJSONObject("request")
                ?.optString("entry_point_selector")
                ?.removePrefix("0x")
                ?.takeIf { it.isNotEmpty() }
                ?.toBigInteger(HEX)
    }

    private fun recordedCase(name: String): JSONObject {
        val context = InstrumentationRegistry.getInstrumentation().context
        val lines =
            context.assets
                .open("extension-account-recovery.jsonl")
                .bufferedReader()
                .readLines()
        return lines
            .map(::JSONObject)
            .first { it.optString("block") == "argentReview" && it.optString("name") == name }
    }

    private fun readyWallet(): Pair<WalletCore, AccountRecord> {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val core =
            WalletCore(
                File(context.cacheDir, UUID.randomUUID().toString()).absolutePath,
                DeviceClock(context.contentResolver),
            )
        core.importWallet(PublicWallet.PASSPHRASE, PublicWallet.PHRASE)
        val record =
            core
                .restoreRecoveredAccounts(
                    NetworkId.SEPOLIA,
                    listOf(RecoverySelection(AccountFamily.ARGENT, 0u, null, Ladder.ACCOUNT)),
                ).first()
        return core to record
    }

    private fun model(
        step: RecoveryStep,
        name: String,
        ttlMs: Long = 60_000L,
        plans: MutableList<TransferPlan> = mutableListOf(),
    ): RecoveryFlowModel {
        val (core, record) = readyWallet()
        val requests =
            recordedCase(name).getJSONArray("requests").let { array ->
                List(array.length()) { array.getJSONObject(it) }
            }
        return RecoveryFlowModel(core, sepolia, record, step, scope, RecordedNode(requests), ttlMs) { plans += it }
    }

    @Test
    fun startArmsWithMaxFee() =
        runBlocking(Dispatchers.Main) {
            val name = "starting replaces a pending owner escape"
            val flow = model(RecoveryStep.GUARDIAN_START, name)
            assertNull(flow.review())
            val armed = requireNotNull(flow.stage as? RecoveryFlowModel.Stage.Armed) { "not armed: ${flow.stage}" }
            val response = recordedCase(name).getJSONObject("response")
            assertEquals(RecoveryStep.GUARDIAN_START, armed.review.step)
            assertEquals(response.getJSONObject("fee").getString("overallFee"), armed.review.maxFee)
            assertEquals(response.getLong("readyAt").toULong(), armed.review.readyAt)
            assertEquals(ReplacedEscape.OWNER_ESCAPE, armed.review.replaces)
            flow.cancel()
            assertEquals(RecoveryFlowModel.Stage.Idle, flow.stage)
        }

    @Test
    fun refusedReviewShowsSentence() =
        runBlocking(Dispatchers.Main) {
            val name = "a backup guardian"
            val flow = model(RecoveryStep.GUARDIAN_START, name)
            assertEquals(recordedCase(name).getString("thrown"), flow.review())
            assertEquals(RecoveryFlowModel.Stage.Idle, flow.stage)
        }

    @Test
    fun twoFactorOnReadyIsRefused() =
        runBlocking(Dispatchers.Main) {
            val plans = mutableListOf<TransferPlan>()
            val flow = model(RecoveryStep.TWO_FACTOR, "no escape: start", plans = plans)
            assertEquals("Account recovery is only available for Braavos accounts", flow.review())
            assertTrue("no plan was opened", plans.isEmpty())
        }

    @Test
    fun armedConfirmationDisarms() =
        runBlocking(Dispatchers.Main) {
            val plans = mutableListOf<TransferPlan>()
            val flow = model(RecoveryStep.GUARDIAN_START, "no escape: start", ttlMs = 50L, plans = plans)
            assertNull(flow.review())
            assertTrue(flow.stage is RecoveryFlowModel.Stage.Armed)
            repeat(POLLS) { if (flow.stage != RecoveryFlowModel.Stage.Idle) delay(POLL_MS) }
            assertEquals(RecoveryFlowModel.Stage.Idle, flow.stage)
            assertNull("nothing is armed", flow.confirm())
            val closed = withContext(Dispatchers.Default) { runCatching { plans.first().advance(StepReply.Confirm) } }
            assertTrue("the plan is closed", closed.exceptionOrNull() is SendException)
        }

    private companion object {
        const val HEX = 16
        const val POLLS = 100
        const val POLL_MS = 20L
    }
}
