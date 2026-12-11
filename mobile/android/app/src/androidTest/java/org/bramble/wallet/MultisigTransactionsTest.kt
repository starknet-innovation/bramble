package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
import org.bramble.core.ArgentMultisigConfig
import org.bramble.core.ConfigChange
import org.bramble.core.CoreException
import org.bramble.core.IntentState
import org.bramble.core.MultisigIntent
import org.bramble.core.MultisigProposalRequest
import org.bramble.core.MultisigStateRead
import org.bramble.core.MultisigTxFailure
import org.bramble.core.MultisigTxStep
import org.bramble.core.NetworkId
import org.bramble.core.RecoverySelection
import org.bramble.core.StaleReason
import org.bramble.core.TokenPreferences
import org.bramble.core.WalletCore
import org.bramble.core.argentSignerGuid
import org.bramble.core.gatewayRefusalMessage
import org.bramble.core.supportedNetworks
import org.bramble.wallet.coordination.ChainPost
import org.bramble.wallet.coordination.IntentAction
import org.bramble.wallet.coordination.IntentCardText
import org.bramble.wallet.coordination.MultisigCopy
import org.bramble.wallet.coordination.MultisigTxException
import org.bramble.wallet.coordination.MultisigTxText
import org.bramble.wallet.coordination.SignatureFragment
import org.bramble.wallet.coordination.readAuthority
import org.bramble.wallet.coordination.readState
import org.bramble.wallet.coordination.runPlan
import org.bramble.wallet.coordination.settleSubmitted
import org.bramble.wallet.coordination.shareResult
import org.bramble.wallet.coordination.snapshotClassHash
import org.bramble.wallet.security.DeviceClock
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.URL
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger

/**
 * Multisig transactions (M18) through the app's byte-moving code ([readAuthority], [readState],
 * [runPlan] over `RpcEndpoint`), port of the iOS `MultisigTransactionsTests`: a fake node answers
 * from the extension's recorded proposal (`extension-multisig-transactions.json`), and the
 * proposal, both co-signatures and the submission must come out as the extension's bytes. The core
 * signs; the one write goes to the fake node and nothing reaches a network.
 */
@RunWith(AndroidJUnit4::class)
class MultisigTransactionsTest {
    private lateinit var net: JSONObject
    private lateinit var core: WalletCore
    private lateinit var node: MultisigNode
    private val network = supportedNetworks().first { it.network == NetworkId.SEPOLIA }

    private val account get() = net.getJSONObject("account")
    private val proposal get() = net.getJSONObject("proposal")
    private val multisigId get() = account.getString("id")
    private val address get() = account.getString("address")

    @Before
    fun setUp() {
        val context = InstrumentationRegistry.getInstrumentation()
        val text =
            context.context.assets
                .open(
                    "extension-multisig-transactions.json",
                ).bufferedReader()
                .use { it.readText() }
        val fixture = JSONObject(text)
        val networks = fixture.getJSONArray("networks")
        net =
            (0 until networks.length()).map(networks::getJSONObject).first { it.getString("networkId") == "SN_SEPOLIA" }
        val dir = File(context.targetContext.cacheDir, UUID.randomUUID().toString())
        core = WalletCore(dir.absolutePath, DeviceClock(context.targetContext.contentResolver))
        core.importWallet("parity password", fixture.getString("mnemonic"))
        core.restoreRecoveredAccounts(
            NetworkId.SEPOLIA,
            (0u..3u).map { RecoverySelection(AccountFamily.OPEN_ZEPPELIN, it, null) },
        )
        val deploy = net.getJSONObject("deploy")
        val input = deploy.getJSONObject("input")
        core.saveMultisigSetup(
            NetworkId.SEPOLIA,
            null,
            ArgentMultisigConfig(input.getInt("threshold").toUInt(), strings(input.getJSONArray("signerPublicKeys"))),
            input.getString("salt"),
            signer(deploy.getInt("deployerAccountIndex")),
        )
        node = MultisigNode(account, proposal)
    }

    private fun strings(array: JSONArray) = (0 until array.length()).map(array::getString)

    private fun signer(index: Int): String {
        val signers = net.getJSONArray("signers")
        val key = (0 until signers.length()).map(signers::getJSONObject).first { it.getInt("accountIndex") == index }
        return core.accountRecords(NetworkId.SEPOLIA).first { it.publicKey == key.getString("publicKey") }.id
    }

    private fun digits(felt: String) = felt.lowercase().removePrefix("0x").trimStart('0')

    /** The fixture's one STRK transfer, as the composer sends it. */
    private fun transfer(): MultisigProposalRequest {
        val call = proposal.getJSONArray("calls").getJSONObject(0)
        val calldata = strings(call.getJSONArray("calldata"))
        val low = calldata[1].removePrefix("0x").toBigInteger(16)
        val amount =
            low
                .toBigDecimal()
                .movePointLeft(18)
                .stripTrailingZeros()
                .toPlainString()
        val token =
            TokenPreferences(null).tracked(NetworkId.SEPOLIA).first {
                digits(it.token.address) == digits(call.getString("contractAddress"))
            }
        return MultisigProposalRequest.Transfer(token.token.id, calldata[0], amount)
    }

    private suspend fun propose(confirmResend: Boolean = false): MultisigTxStep {
        val read = readAuthority(address, network, node)
        val plan = core.proposeMultisigTransaction(read, transfer(), TokenPreferences(null), confirmResend)
        return runPlan(network, node) { plan.advance(it) }
    }

    private suspend fun intentRead(id: String): MultisigStateRead =
        readState(network, node) { core.multisigIntentRead(id, NOW_MS) }

    private fun stored(id: String): MultisigIntent = core.multisigIntents(multisigId).first { it.id == id }

    @Test
    fun proposeCosignSubmit() =
        runBlocking {
            val step = propose() as MultisigTxStep.Proposed
            var intent = stored(step.intentId)
            assertEquals(proposal.getString("proposalPackage"), intent.`package`)
            val cosigners = proposal.getJSONArray("cosignerAccountIndexes")
            for (i in 0 until cosigners.length()) {
                intent = core.signMultisigIntent(intent.id, signer(cosigners.getInt(i)), intentRead(intent.id))
            }
            assertEquals(IntentState.READY, intent.state)
            assertEquals(proposal.getString("readyPackage"), intent.`package`)
            assertEquals(IntentAction.SUBMIT, MultisigTxText.action(intent, false, true, fresh = true).first)
            val submission = core.submitMultisigIntent(intent.id, intentRead(intent.id))
            val sent = runPlan(network, node) { submission.advance(it) }
            assertEquals(MultisigTxStep.Submitted(proposal.getString("transactionHash")), sent)
            assertEquals("the threshold signature is posted exactly once", 1, node.writes.get())
            assertEquals(IntentState.SUBMITTED, stored(intent.id).state)
        }

    /**
     * "Share securely with co-signers" (audit A6): refused with no saved co-signer; with another
     * wallet's coordination key saved for signer 4, one wrap per co-signer, durable once a relay
     * acknowledges every frame, and unavailable while none has.
     */
    @Test
    fun shareReachesASavedCosigner() =
        runBlocking {
            val id = (propose() as MultisigTxStep.Proposed).intentId
            assertThrows(CoreException::class.java) { core.shareMultisigIntent(id, NOW_MS / 1000u) }
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val dir = File(context.cacheDir, UUID.randomUUID().toString())
            val other = WalletCore(dir.absolutePath, DeviceClock(context.contentResolver))
            other.importWallet("parity password", OTHER_PHRASE)
            val signers = net.getJSONArray("signers")
            val key = (0 until signers.length()).map(signers::getJSONObject).first { it.getInt("accountIndex") == 4 }
            val cosigner = other.nostrPublicKey()
            core.saveContact(NetworkId.SEPOLIA, "Co-signer", "0x123", key.getString("publicKey"), cosigner)
            val plan = core.shareMultisigIntent(id, NOW_MS / 1000u)
            assertTrue(plan.eventFrames().isNotEmpty())
            assertThrows(CoreException.Coordination::class.java) { plan.outcome() }
            plan.eventFrames().forEach { frame ->
                val event = JSONArray(frame).getJSONObject(1).getString("id")
                plan.acceptFrame(0u, """["OK","$event",true,""]""")
            }
            assertTrue(plan.durable())
            assertEquals("Shared securely with 1 co-signer", shareResult(plan.outcome()))
        }

    /**
     * A submitted intent's activity row is read by `refreshActivity` for the multisig id
     * (wallet-core #115), and the core's next list settles the intent from it. Never a write.
     */
    @Test
    fun submittedIntentSettles() =
        runBlocking {
            val id = (propose() as MultisigTxStep.Proposed).intentId
            val cosigners = proposal.getJSONArray("cosignerAccountIndexes")
            for (i in 0 until cosigners.length()) {
                core.signMultisigIntent(id, signer(cosigners.getInt(i)), intentRead(id))
            }
            val submission = core.submitMultisigIntent(id, intentRead(id))
            runPlan(network, node) { submission.advance(it) }
            assertEquals(IntentState.SUBMITTED, stored(id).state)

            node.landed = true
            assertTrue(settleSubmitted(core.multisigIntents(multisigId), multisigId, core, network, node))
            assertEquals(IntentState.ACCEPTED, stored(id).state)
            assertEquals("settling never writes", 1, node.writes.get())
        }

    /** The nonce moved past a collecting intent: it goes stale, and a resend needs "Send anyway". */
    @Test
    fun staleAndResendGuards() =
        runBlocking {
            val id = (propose() as MultisigTxStep.Proposed).intentId
            node.nonce = "0x6"
            val read = intentRead(id)
            assertThrows(Exception::class.java) { core.signMultisigIntent(id, signer(1), read) }
            assertEquals(StaleReason.NONCE, stored(id).staleReason)
            assertEquals(IntentAction.UPDATE_FEE, MultisigTxText.action(stored(id), true, true, fresh = true).first)
            assertEquals(MultisigTxStep.Failed(MultisigTxFailure.RESEND_UNCONFIRMED), propose())
            assertEquals(MultisigTxStep.Proposed::class, propose(confirmResend = true)::class)
            assertEquals("proposing never writes", 0, node.writes.get())
        }

    private suspend fun ready(): MultisigIntent {
        var intent = stored((propose() as MultisigTxStep.Proposed).intentId)
        val cosigners = proposal.getJSONArray("cosignerAccountIndexes")
        for (i in 0 until cosigners.length()) {
            intent = core.signMultisigIntent(intent.id, signer(cosigners.getInt(i)), intentRead(intent.id))
        }
        return intent
    }

    private suspend fun repropose(staleId: String): MultisigTxStep {
        val read = readAuthority(address, network, node)
        val request = MultisigProposalRequest.Repropose(staleId)
        val plan = core.proposeMultisigTransaction(read, request, TokenPreferences(null), false)
        return runPlan(network, node) { plan.advance(it) }
    }

    /** A fee-refused intent is proposed again once (#990); its stale card then continues that version. */
    @Test
    fun feeRefusedIsUpdatedOnce() =
        runBlocking {
            val intent = ready()
            node.refuseFee = true
            val submission = core.submitMultisigIntent(intent.id, intentRead(intent.id))
            val refused = runPlan(network, node) { submission.advance(it) }
            assertEquals(MultisigTxStep.Failed(MultisigTxFailure.FEE_EXPIRED), refused)
            val stale = stored(intent.id)
            assertEquals(StaleReason.FEE, stale.staleReason)
            assertNull(core.multisigFeeReplacement(stale.id))
            assertEquals(IntentAction.UPDATE_FEE, MultisigTxText.action(stale, false, true, fresh = true).first)
            node.refuseFee = false
            node.gasBump = GAS_BUMP
            val updatedId = (repropose(stale.id) as MultisigTxStep.Proposed).intentId
            val updated = stored(updatedId)
            assertEquals(stale.calls, updated.calls)
            assertEquals(stale.nonce, updated.nonce)
            assertEquals(updatedId, core.multisigFeeReplacement(stale.id)?.id)
            assertEquals(
                MultisigCopy.actionContinueFeeUpdated,
                IntentCardText.updateFeeLabel(stale, hasReplacement = true),
            )
            assertEquals("only the refused submission was posted", 1, node.writes.get())
        }

    /**
     * The wallet gateway refuses the submission before forwarding it (audit A3): the core ends
     * `GatewayRefused`, the screen shows its sentence, nothing is filed and the intent stays ready.
     */
    @Test
    fun gatewayRefusalStaysReady() =
        runBlocking {
            assertEquals("wallet.nodes.starknet.org", URL(network.rpcUrls.first()).host)
            val intent = ready()
            node.gatewayRefusal = "screening_denied"
            val submission = core.submitMultisigIntent(intent.id, intentRead(intent.id))
            val refused = runPlan(network, node) { submission.advance(it) }
            assertEquals(MultisigTxStep.GatewayRefused("screening_denied"), refused)
            assertEquals(gatewayRefusalMessage("screening_denied"), MultisigTxException(refused).message)
            assertEquals(IntentState.READY, stored(intent.id).state)
            assertEquals("the refused submission was posted once", 1, node.writes.get())
            node.gatewayRefusal = null
            val again = core.submitMultisigIntent(intent.id, intentRead(intent.id))
            val sent = runPlan(network, node) { again.advance(it) }
            assertEquals(MultisigTxStep.Submitted(proposal.getString("transactionHash")), sent)
        }

    @Test
    fun deletedIntentIsGone() =
        runBlocking<Unit> {
            val id = (propose() as MultisigTxStep.Proposed).intentId
            core.removeMultisigIntent(id)
            assertTrue(core.multisigIntents(multisigId).isEmpty())
            assertThrows(Exception::class.java) { core.removeMultisigIntent(id) }
        }

    /** The extension's own signatures (its ready package), pasted one at a time, verified by the core. */
    @Test
    fun pastedSignatureCountsOnce() =
        runBlocking {
            val id = (propose() as MultisigTxStep.Proposed).intentId
            val readyPackage = proposal.getString("readyPackage")
            val signatures = JSONObject(readyPackage).getJSONObject("intent").getJSONArray("signatures")
            val fragments = (0 until signatures.length()).map { SignatureFragment.parse(signatures.getString(it))!! }
            assertNull(SignatureFragment.parse("""{"publicKey":"0x1","r":"0x2"}"""))
            assertNull(SignatureFragment.parse("""{"publicKey":"0x1","r":"0x2","s":"0x3","x":"0x4"}"""))
            assertNull(SignatureFragment.parse("""{"publicKey":"0x1","r":2,"s":"0x3"}"""))
            assertNull(SignatureFragment.parse("""{"publicKey":"0x1","r":"0x2","s":"0x3"}x"""))
            val first = fragments[0]
            val before = intentRead(id)
            assertThrows(Exception::class.java) {
                core.importMultisigSignature(id, first.publicKey, first.s, first.r, before)
            }
            var intent = core.importMultisigSignature(id, first.publicKey, first.r, first.s, intentRead(id))
            assertEquals(1, intent.signedPublicKeys.size)
            val again = intentRead(id)
            assertThrows(Exception::class.java) {
                core.importMultisigSignature(id, first.publicKey, first.r, first.s, again)
            }
            val second = fragments[1]
            intent = core.importMultisigSignature(id, second.publicKey, second.r, second.s, intentRead(id))
            assertEquals(IntentState.READY, intent.state)
            assertEquals(readyPackage, intent.`package`)
        }

    /** A signer change carries its decoded change (wallet-core #172) and the snapshot's class hash. */
    @Test
    fun signerChangeIsDecoded() =
        runBlocking {
            val signers = net.getJSONArray("signers")
            val added =
                (0 until signers.length())
                    .map(signers::getJSONObject)
                    .first { it.getInt("accountIndex") == 3 }
                    .getString("publicKey")
            val read = readAuthority(address, network, node)
            val request = MultisigProposalRequest.ChangeSigners(ConfigChange.AddSigners(listOf(added), 2u))
            val plan = core.proposeMultisigTransaction(read, request, TokenPreferences(null), false)
            val id = (runPlan(network, node) { plan.advance(it) } as MultisigTxStep.Proposed).intentId
            val intent = stored(id)
            val next = intent.nextConfig!!
            assertEquals(4, next.signerPublicKeys.size)
            assertEquals("Threshold · 2 of 3 before → 2 of 4 after", IntentCardText.changeThreshold(intent, 3, next))
            assertEquals(listOf(added), IntentCardText.changeLines(intent.change!!).map { it.key })
            assertEquals(account.getString("classHash"), snapshotClassHash(intent))
        }

    /** `wallet.renameMultisig` (audit A7): a name round-trips, none clears it, untrimmed is refused. */
    @Test
    fun renameSetsAndClears() {
        assertEquals("Treasury", core.renameMultisig(multisigId, "Treasury").name)
        assertNull(core.renameMultisig(multisigId, null).name)
        assertThrows(CoreException::class.java) { core.renameMultisig(multisigId, " x") }
        assertThrows(CoreException::class.java) { core.renameMultisig("nope", "x") }
    }

    /**
     * The silent refresh a shared account's view runs on open (audits A8/A20), as
     * `CoordinationStore.refreshShared` drives it; an unreachable chain leaves the record as stored.
     */
    @Test
    fun refreshIgnoresAnOfflineChain() =
        runBlocking {
            suspend fun refresh(post: ChainPost) =
                core.multisigRefreshRead(multisigId, NOW_MS).let { stale ->
                    readState(network, post) { stale }
                    core.refreshMultisig(readAuthority(address, network, post), null, stale)
                }
            val refreshed = refresh(node)
            assertTrue(refreshed.hasCurrentConfig)
            assertEquals(refreshed, refresh { _, _, _ -> error("offline") })
        }

    private companion object {
        const val NOW_MS: ULong = 1_790_000_000_000u

        /** The BIP-39 test phrase: a public second wallet, for its coordination key. */
        const val OTHER_PHRASE =
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"

        /** More L2 gas in the estimate, so a fee update freezes other bounds (another hash). */
        const val GAS_BUMP = 0x1000
    }
}

/**
 * A fake node for one multisig: its authority, the recorded nonce and fee estimate, no known
 * transaction hashes until [landed] (then every status read answers accepted on L2), and the
 * recorded acceptance of the one write, which it counts.
 */
private class MultisigNode(
    account: JSONObject,
    proposal: JSONObject,
) : ChainPost,
    RpcPost {
    private val classHash = account.getString("classHash")
    private val config = account.getJSONObject("currentConfig")
    private val guids =
        config.getJSONArray("signerPublicKeys").let { keys ->
            (0 until keys.length()).map { argentSignerGuid(keys.getString(it)) }
        }
    private val estimate = recorded(proposal, "prepare", "starknet_estimateFee")
    private val accepted = recorded(proposal, "submit", "starknet_addInvokeTransaction")

    @Volatile var nonce = "0x5"

    @Volatile var landed = false

    /** The node refuses the next writes' signed fee, as a sequencer does once gas prices rose. */
    @Volatile var refuseFee = false

    /** The wallet gateway's pre-forward code (a 403) for the next writes, or null to accept them. */
    @Volatile var gatewayRefusal: String? = null

    /** Added to the recorded estimate's L2 gas consumed. */
    @Volatile var gasBump = 0
    val writes = AtomicInteger()

    private fun recorded(
        proposal: JSONObject,
        phase: String,
        method: String,
    ): Any {
        val lines = proposal.getJSONArray(phase)
        return (0 until lines.length())
            .map { JSONObject(lines.getString(it)) }
            .first { it.getString("method") == method }
            .getJSONObject("reply")
            .get("result")
    }

    override fun post(
        url: URL,
        body: String,
        maxBytes: Int,
    ): String = post(url, body, false)

    override fun post(
        url: URL,
        body: String,
        write: Boolean,
    ): String {
        val request = JSONObject(body)
        val id = request.getLong("id")
        val selector =
            request.optJSONObject("params")?.optJSONObject("request")?.optString("entry_point_selector") ?: ""
        val refusal = gatewayRefusal
        if (request.getString("method") == "starknet_addInvokeTransaction" && refusal != null) {
            check(write)
            writes.incrementAndGet()
            throw RefusedWriteException(HTTP_FORBIDDEN, """{"error":"$refusal"}""")
        }
        if (request.getString("method") == "starknet_addInvokeTransaction" && refuseFee) {
            check(write)
            writes.incrementAndGet()
            return """{"jsonrpc":"2.0","id":$id,"error":$FEE_REFUSED}"""
        }
        val result = answer(request.getString("method"), selector, write)
        return result?.let { JSONObject(mapOf("jsonrpc" to "2.0", "id" to id, "result" to it)).toString() }
            ?: """{"jsonrpc":"2.0","id":$id,"error":$NOT_FOUND}"""
    }

    /** The result for [method], or null for a hash this node does not know. */
    private fun answer(
        method: String,
        selector: String,
        write: Boolean,
    ): Any? =
        when (method) {
            "starknet_chainId" -> "0x534e5f5345504f4c4941"
            "starknet_blockHashAndNumber" -> JSONObject(mapOf("block_hash" to "0x1", "block_number" to 1))
            "starknet_getClassHashAt" -> classHash
            "starknet_call" -> callResult(selector)
            "starknet_getNonce" -> nonce
            "starknet_estimateFee" -> bumped()
            "starknet_getTransactionStatus" -> ACCEPTED.takeIf { landed }
            "starknet_addInvokeTransaction" -> accepted.also { check(write) }.also { writes.incrementAndGet() }
            else -> null
        }

    private fun bumped(): Any {
        val rows = (estimate as? JSONArray)?.takeIf { gasBump != 0 } ?: return estimate
        val copy = JSONArray(rows.toString())
        val row = copy.getJSONObject(0)
        val consumed = row.getString("l2_gas_consumed").removePrefix("0x").toLong(16)
        row.put("l2_gas_consumed", "0x" + (consumed + gasBump).toString(16))
        return copy
    }

    private fun callResult(selector: String): JSONArray =
        if (selector.startsWith("0x1753")) {
            JSONArray(listOf("0x" + config.getInt("threshold").toString(16)))
        } else {
            JSONArray(listOf("0x" + guids.size.toString(16)) + guids)
        }

    private companion object {
        /** `TXN_HASH_NOT_FOUND`, the answer to every hash lookup. */
        const val NOT_FOUND = """{"code":29,"message":"Transaction hash not found"}"""

        /** A sequencer's refusal of a signed fee below the current gas price. */
        const val FEE_REFUSED =
            """{"code":55,"message":"Account validation failed","data":"Max L2 gas price (0x1) is """ +
                """lower than the actual gas price: 0x2"}"""

        /** The status the gateway sends `screening_denied` and `address_not_allowed` on. */
        const val HTTP_FORBIDDEN = 403

        /** A landed transaction's status. */
        val ACCEPTED = JSONObject(mapOf("finality_status" to "ACCEPTED_ON_L2", "execution_status" to "SUCCEEDED"))
    }
}
