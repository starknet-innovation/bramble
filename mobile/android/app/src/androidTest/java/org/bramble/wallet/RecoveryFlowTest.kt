package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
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
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.StepReply
import org.bramble.core.TransferPlan
import org.bramble.core.WalletCore
import org.bramble.core.supportedNetworks
import org.bramble.wallet.security.DeviceClock
import org.bramble.wallet.send.RecoveryFlowModel
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.send.SendFailureText
import org.bramble.wallet.send.droppedRecovery
import org.bramble.wallet.send.reviewFailureText
import org.bramble.wallet.ui.wallet.RecoveryCopy
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.math.BigInteger
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

/**
 * The recovery action's model over the real core, twin of the iOS `RecoveryFlowModelTests`: the
 * published phrase's Ready account reviews a guardian removal against the extension's recorded
 * node (`extension-account-recovery.jsonl`), arming with the extension's maximum fee; a refused
 * review shows the extension's sentence; the other family's step is refused before any plan; and
 * the armed confirmation disarms itself or is dropped, closing the plan; a node error at review is
 * shown as the send flow words it; and Confirm attempts exactly one write, settling (plan closed,
 * stage idle) even when its caller is cancelled mid-write. Writes are refused: nothing is broadcast.
 */
@RunWith(AndroidJUnit4::class)
class RecoveryFlowTest {
    private val sepolia = supportedNetworks().first { it.network == NetworkId.SEPOLIA }

    /** Runs the confirmation's expiry. */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /**
     * Answers each read with the extension's reply to the same method and entry point, and
     * [failing] with a node error. Refuses (and counts) writes.
     */
    private class RecordedNode(
        private val requests: List<JSONObject>,
        private val failing: String? = null,
    ) : RpcPost {
        val writes = AtomicInteger()

        override fun post(
            url: java.net.URL,
            body: String,
            write: Boolean,
        ): String {
            if (write) {
                writes.incrementAndGet()
                throw IOException("writes are refused")
            }
            val request = JSONObject(body)
            val method = request.getString("method")
            val params = request.optJSONObject("params")
            val reply =
                if (method == "starknet_chainId") {
                    JSONObject().put("result", "0x534e5f5345504f4c4941")
                } else if (method == failing) {
                    val error = JSONObject().put("code", NODE_ERROR).put("message", "Transaction execution error")
                    JSONObject().put("error", error)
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

    private fun requests(name: String): List<JSONObject> =
        recordedCase(name).getJSONArray("requests").let { array ->
            List(array.length()) { array.getJSONObject(it) }
        }

    private fun model(
        step: RecoveryStep,
        name: String,
        ttlMs: Long = 60_000L,
        plans: MutableList<TransferPlan> = mutableListOf(),
        node: RecordedNode = RecordedNode(requests(name)),
    ): RecoveryFlowModel {
        val (core, record) = readyWallet()
        return RecoveryFlowModel(core, sepolia, record, step, scope, node, ttlMs) { plans += it }
    }

    private suspend fun isClosed(plan: TransferPlan): Boolean =
        withContext(Dispatchers.Default) { runCatching { plan.advance(StepReply.Confirm) } }
            .exceptionOrNull() is SendException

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

    @Test
    fun confirmPostsOnce() =
        runBlocking(Dispatchers.Main) {
            val plans = mutableListOf<TransferPlan>()
            val node = RecordedNode(requests("no escape: start"))
            val flow = model(RecoveryStep.GUARDIAN_START, "no escape: start", plans = plans, node = node)
            assertNull(flow.review())
            val outcome = requireNotNull(flow.confirm())
            assertFalse(outcome.succeeded)
            assertEquals("one write attempt, never retried", 1, node.writes.get())
            assertEquals(RecoveryFlowModel.Stage.Idle, flow.stage)
            assertTrue("the plan is closed", isClosed(plans.first()))
            assertNull("the confirmation is spent", flow.confirm())
            assertEquals(1, node.writes.get())
        }

    @Test
    fun cancelledCallerStillSettles() =
        runBlocking(Dispatchers.Main) {
            val plans = mutableListOf<TransferPlan>()
            val node = RecordedNode(requests("no escape: start"))
            val held = CountDownLatch(1)
            val gated =
                RpcPost { url, body, write ->
                    if (write) held.await()
                    node.post(url, body, write)
                }
            val (core, record) = readyWallet()
            val flow =
                RecoveryFlowModel(core, sepolia, record, RecoveryStep.GUARDIAN_START, scope, gated) { plans += it }
            assertNull(flow.review())
            val caller = scope.launch { flow.confirm() }
            repeat(POLLS) { if (flow.stage != RecoveryFlowModel.Stage.Submitting) delay(POLL_MS) }
            // The caller (a card leaving composition) is cancelled while the write is in flight.
            caller.cancel()
            held.countDown()
            repeat(POLLS) { if (flow.stage != RecoveryFlowModel.Stage.Idle) delay(POLL_MS) }
            assertEquals(RecoveryFlowModel.Stage.Idle, flow.stage)
            assertEquals(1, node.writes.get())
            assertTrue("the plan is closed", isClosed(plans.first()))
        }

    @Test
    fun droppedMidReviewIsQuiet() =
        runBlocking(Dispatchers.Main) {
            val plans = mutableListOf<TransferPlan>()
            val node = RecordedNode(requests("no escape: start"))
            val entered = CountDownLatch(1)
            val held = CountDownLatch(1)
            val gated =
                RpcPost { url, body, write ->
                    entered.countDown()
                    held.await()
                    node.post(url, body, write)
                }
            val (core, record) = readyWallet()
            val flow =
                RecoveryFlowModel(core, sepolia, record, RecoveryStep.GUARDIAN_START, scope, gated) { plans += it }
            val review = scope.async { flow.review() }
            withContext(Dispatchers.IO) { entered.await() }
            // The review is waiting on the node: a lock, or an account, network or verdict change.
            assertNull(droppedRecovery(flow))
            held.countDown()
            assertNull("a dropped review shows no toast", review.await())
            assertEquals(RecoveryFlowModel.Stage.Idle, flow.stage)
            assertTrue("the plan is closed", isClosed(plans.first()))
        }

    @Test
    fun nodeErrorAtReviewIsShown() =
        runBlocking(Dispatchers.Main) {
            val node = RecordedNode(requests("no escape: start"), failing = "starknet_estimateFee")
            val failure = requireNotNull(model(RecoveryStep.GUARDIAN_START, "no escape: start", node = node).review())
            assertNotEquals(RecoveryCopy.reviewFailed, failure)
            assertTrue(failure, failure.startsWith(SendCopy.failurePrefix))
        }

    @Test
    fun changeDropsArmedConfirmation() =
        runBlocking(Dispatchers.Main) {
            val plans = mutableListOf<TransferPlan>()
            val flow = model(RecoveryStep.GUARDIAN_START, "no escape: start", plans = plans)
            assertNull(flow.review())
            assertNull(droppedRecovery(flow))
            assertEquals(RecoveryFlowModel.Stage.Idle, flow.stage)
            assertTrue("the plan is closed", isClosed(plans.first()))
        }

    @Test
    fun reviewFailureWording() {
        val node = SendFailure(SendFailureCode.NODE_ERROR, null, "Transaction execution error")
        assertEquals(SendFailureText.message(node), reviewFailureText(node))
        assertEquals(RecoveryCopy.reviewFailed, reviewFailureText(null))
    }

    private companion object {
        const val NODE_ERROR = 41
        const val HEX = 16
        const val POLLS = 100
        const val POLL_MS = 20L
    }
}
