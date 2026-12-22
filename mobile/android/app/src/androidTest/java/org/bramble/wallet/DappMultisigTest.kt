package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
import org.bramble.core.ArgentMultisigConfig
import org.bramble.core.DappInvokeStart
import org.bramble.core.HttpOutcome
import org.bramble.core.IntentState
import org.bramble.core.NetworkId
import org.bramble.core.RecoverySelection
import org.bramble.core.SendFailureCode
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.WalletCore
import org.bramble.core.supportedNetworks
import org.bramble.wallet.browser.DappPresented
import org.bramble.wallet.browser.DappRequest
import org.bramble.wallet.browser.DappRequestSink
import org.bramble.wallet.browser.dappErrorMessage
import org.bramble.wallet.browser.multisigThreshold
import org.bramble.wallet.coordination.readAuthority
import org.bramble.wallet.portfolio.PortfolioTransport
import org.bramble.wallet.security.DeviceClock
import org.bramble.wallet.send.SendDriver
import org.bramble.wallet.send.SendFailureText
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/**
 * A presented multisig in the browser (wallet-core `docs/dapp-host.md`), as iOS `DappMultisigTests`:
 * choosing it tells the page, its invoke card is shown, threshold 1 runs the ordinary plan and above
 * 1 approving stores the calls for the other signers without sending, and a selection file that
 * cannot be opened shows sites no account until the person clears it. Over the fixture multisig's
 * fake node; no test reaches the network and none writes to the node.
 */
@RunWith(AndroidJUnit4::class)
class DappMultisigTest {
    private val origin = "https://app.example.com"
    private val id = "0f8fad5b-d9cb-469f-a165-70867728950e"
    private val network = supportedNetworks().first { it.network == NetworkId.SEPOLIA }
    private val sent = mutableListOf<List<String>>()
    private lateinit var net: JSONObject
    private lateinit var dir: File
    private lateinit var core: WalletCore
    private lateinit var node: MultisigNode
    private lateinit var sink: DappRequestSink

    private val account get() = net.getJSONObject("account")
    private val proposal get() = net.getJSONObject("proposal")
    private val address get() = account.getString("address")

    @Before
    fun setUp() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val fixture =
            JSONObject(
                instrumentation.context.assets
                    .open("extension-multisig-transactions.json")
                    .bufferedReader()
                    .use { it.readText() },
            )
        val networks = fixture.getJSONArray("networks")
        net =
            (0 until networks.length()).map(networks::getJSONObject).first { it.getString("networkId") == "SN_SEPOLIA" }
        dir = File(instrumentation.targetContext.cacheDir, UUID.randomUUID().toString())
        core = WalletCore(dir.absolutePath, DeviceClock(instrumentation.targetContext.contentResolver))
        core.importWallet("parity password", fixture.getString("mnemonic"))
        core.restoreRecoveredAccounts(
            NetworkId.SEPOLIA,
            (0u..3u).map { RecoverySelection(AccountFamily.OPEN_ZEPPELIN, it, null) },
        )
        core.selectAccount(signer(0))
        node = MultisigNode(account, proposal)
        sink =
            DappRequestSink(
                core,
                rpc = node,
                http = PortfolioTransport { HttpOutcome(0u, null, null, false) },
                chain = node,
            )
        sink.page.committed(origin)
        sink.page.emit = { _, accounts -> sent += accounts }
    }

    private fun signerKey(index: Int): String {
        val signers = net.getJSONArray("signers")
        return (0 until signers.length())
            .map(signers::getJSONObject)
            .first { it.getInt("accountIndex") == index }
            .getString("publicKey")
    }

    private fun signer(index: Int): String =
        core.accountRecords(NetworkId.SEPOLIA).first { it.publicKey == signerKey(index) }.id

    /**
     * Saves the multisig at [threshold] (the fixture's 2, or a counterfactual 1 over the same
     * signers), reads it from the node as the shared account's refresh does (a card needs its
     * signers), and presents it.
     */
    private suspend fun presented(threshold: UInt = 2u): String {
        val input = net.getJSONObject("deploy").getJSONObject("input")
        val salt = if (threshold == 2u) input.getString("salt") else "0x1"
        val keys = (0..2).map(::signerKey)
        val record =
            core.saveMultisigSetup(
                NetworkId.SEPOLIA,
                null,
                ArgentMultisigConfig(threshold, keys),
                salt,
                signer(0),
            )
        node.threshold = threshold.toInt()
        core.refreshMultisig(readAuthority(record.address, network, node), null, null)
        sink.multisig.present(record.id, NetworkId.SEPOLIA)
        return record.id
    }

    /** Connects the presented multisig through its card, echoing its id as the reviewed account. */
    private fun connect(multisigId: String) {
        sink.answer(DappRequest(origin, id, "wallet_requestAccounts"), NetworkId.SEPOLIA)
        assertEquals(1, sink.approve(sink.cards.single(), multisigId).size)
    }

    /** The fixture proposal's STRK transfer, as a site sends it. */
    private fun invokeCard(): DappRequestSink.Card {
        val params = JSONObject().put("calls", proposal.getJSONArray("calls")).toString()
        val answer = sink.answer(DappRequest(origin, id, "wallet_addInvokeTransaction", params), NetworkId.SEPOLIA)
        assertTrue("a multisig's invoke card is shown, not declined", answer is DappRequestSink.Answer.Held)
        return sink.cards.single()
    }

    private fun errorCode(settled: List<DappRequestSink.Settled>): Int =
        JSONObject(settled.single().json).getJSONObject("error").getInt("code")

    @Test
    fun presentingTellsThePage() =
        runBlocking {
            val multisigId = presented()
            assertEquals(DappPresented.Multisig(multisigId), sink.multisig.presented)
            assertEquals(multisigId, core.selectedMultisig())
            connect(multisigId)
            assertEquals("the page was given the multisig by its own request", emptyList<List<String>>(), sent)

            sink.multisig.present(null, NetworkId.SEPOLIA)
            assertEquals(DappPresented.Active, sink.multisig.presented)
            assertEquals("the active account is not connected to this site", listOf(emptyList<String>()), sent)
            sink.multisig.present(multisigId, NetworkId.SEPOLIA)
            assertEquals(listOf(emptyList(), listOf(address)), sent)

            // Removing the multisig drops its grant and the selection; the store's refresh re-reads both.
            core.removeMultisig(multisigId, true)
            sink.multisig.walletChanged(NetworkId.SEPOLIA)
            assertEquals(DappPresented.Active, sink.multisig.presented)
            assertEquals(emptyList<String>(), sent.last())
        }

    @Test
    fun thresholdTwoIsSavedNotSent() =
        runBlocking {
            val multisigId = presented()
            connect(multisigId)
            val card = invokeCard()
            assertEquals(2u, multisigThreshold(card.kind))
            val start = sink.decisions.invoke(card, null)
            check(start is DappInvokeStart.MultisigRead) { "above threshold 1 approving reads the authority first" }
            assertEquals("the sheet stays up to show the outcome", card.id, sink.invoking?.id)
            val proposed = sink.multisig.propose(card, start.read, NetworkId.SEPOLIA)
            assertTrue(proposed.saved)
            assertEquals(163, errorCode(proposed.settled))
            assertEquals("Multisig proposal saved. It was not submitted.", dappErrorMessage(proposed.settled))
            assertEquals(listOf(IntentState.COLLECTING), core.multisigIntents(multisigId).map { it.state })
            assertEquals(0, node.writes.get())
        }

    /** Leave site mid-proposal withdraws the page: nothing is stored for it and nothing answers twice. */
    @Test
    fun leavingMidProposalSavesNothing() =
        runBlocking {
            val multisigId = presented()
            connect(multisigId)
            val card = invokeCard()
            val start = sink.decisions.invoke(card, null)
            check(start is DappInvokeStart.MultisigRead) { "above threshold 1 approving reads the authority first" }
            sink.pageGone()
            val proposed = sink.multisig.propose(card, start.read, NetworkId.SEPOLIA)
            assertEquals("the page left: nothing to answer", emptyList<DappRequestSink.Settled>(), proposed.settled)
            assertFalse(proposed.saved)
            assertEquals(emptyList<Any>(), core.multisigIntents(multisigId))
            assertEquals(emptyList<DappRequestSink.Settled>(), sink.decisions.settleInvoke(card))
            assertEquals(0, node.writes.get())
        }

    /** A proposal whose caller is cancelled (the screen left) still runs to the end and settles once. */
    @Test
    fun cancelledProposalStillSettles() =
        runBlocking {
            val multisigId = presented()
            connect(multisigId)
            val card = invokeCard()
            val start = sink.decisions.invoke(card, null)
            check(start is DappInvokeStart.MultisigRead) { "above threshold 1 approving reads the authority first" }
            val job =
                launch(
                    start = CoroutineStart.UNDISPATCHED,
                ) { sink.multisig.propose(card, start.read, NetworkId.SEPOLIA) }
            job.cancel()
            job.join()
            assertEquals("the proposal ran to the end", 1, core.multisigIntents(multisigId).size)
            assertEquals(
                "already settled, once",
                emptyList<DappRequestSink.Settled>(),
                sink.decisions.settleInvoke(card),
            )
            assertEquals(0, node.writes.get())
        }

    @Test
    fun thresholdOneRunsThePlan() =
        runBlocking {
            val multisigId = presented(1u)
            connect(multisigId)
            val card = invokeCard()
            assertEquals(1u, multisigThreshold(card.kind))
            val start = sink.decisions.invoke(card, null)
            check(start is DappInvokeStart.Plan) { "threshold 1 submits through a plan" }
            assertEquals(SendStep.Review, SendDriver(start.plan, network, node).run(StepReply.Start))
            start.plan.cancel()
            assertEquals(113, errorCode(sink.decisions.settleInvoke(card)))
            assertEquals(0, node.writes.get())
        }

    @Test
    fun thresholdOneChangedSaysSo() =
        runBlocking {
            val multisigId = presented(1u)
            connect(multisigId)
            val card = invokeCard()
            node.threshold = 2
            val start = sink.decisions.invoke(card, null)
            check(start is DappInvokeStart.Plan) { "threshold 1 submits through a plan" }
            // The chain now reports a threshold of 2: one signature no longer suffices.
            val step = SendDriver(start.plan, network, node).run(StepReply.Start)
            check(step is SendStep.Failed) { "Expected a refusal, got $step" }
            val changed = "This multisig changed since this request was reviewed."
            assertEquals(SendFailureCode.MULTISIG_AUTHORITY_CHANGED, step.failure.code)
            assertTrue(SendFailureText.message(step.failure).endsWith(changed))
            assertEquals(changed, dappErrorMessage(sink.decisions.settleInvoke(card)))
            assertEquals(0, node.writes.get())
        }

    @Test
    fun unreadableShowsNoAccount() =
        runBlocking {
            val multisigId = presented()
            connect(multisigId)
            File(dir, "multisig-dapp.json").writeText("not sealed")
            sink.multisig.walletChanged(NetworkId.SEPOLIA)
            assertEquals(DappPresented.Unreadable, sink.multisig.presented)
            assertEquals("no account, and never the vault account behind it", listOf(emptyList<String>()), sent)

            sink.multisig.present(null, NetworkId.SEPOLIA)
            assertEquals(DappPresented.Active, sink.multisig.presented)
            assertNull(core.selectedMultisig())
        }
}
