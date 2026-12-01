package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.bramble.core.HostClock
import org.bramble.core.HttpOutcome
import org.bramble.core.HttpRequest
import org.bramble.core.NetworkId
import org.bramble.core.NftCoverage
import org.bramble.core.NftException
import org.bramble.core.TokenPreferences
import org.bramble.core.WalletCore
import org.bramble.core.rpcLimits
import org.bramble.wallet.browser.DappRequest
import org.bramble.wallet.browser.DappRequestSink
import org.bramble.wallet.nft.gallery
import org.bramble.wallet.nft.nftCoverageMessage
import org.bramble.wallet.portfolio.PortfolioReads
import org.bramble.wallet.portfolio.PortfolioTransport
import org.bramble.wallet.security.DeviceClock
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class NftHostTest {
    @Test
    fun galleryShowsPartialProofs() {
        val core = unlockedCore()
        val account = requireNotNull(core.activeAccount())
        core.setNftIndexerUrl("https://indexer.example/api")
        val tokens = TokenPreferences(null)
        val reads = PortfolioReads(NftNode(account.address), rpcLimits())
        val network = endpointNetwork(account.network, core)
        val gallery = runBlocking { reads.gallery(core.nftGallery(account.id, tokens, true), network) }
        assertEquals(NftCoverage.INCOMPLETE, gallery.coverage)
        assertEquals(listOf("42"), gallery.nfts.map { it.tokenId })
        assertEquals("This list may be missing some NFTs.", nftCoverageMessage(gallery))

        val transfer = core.prepareNftTransfer(account.id, "0x98", "43", "0x123", tokens)
        val answered =
            runBlocking {
                reads.drive(AllowanceReads(transfer::nextCalls, transfer::accept, transfer::restart), network)
            }
        assertFalse(answered)
        assertThrows(NftException.Refused::class.java) { transfer.plan(null) }
    }

    @Test
    fun watchRefreshesAfterSave() {
        val core = unlockedCore()
        val account = requireNotNull(core.activeAccount())
        val refused = DappRequestSink(core, http = NftNode("0x123"))
        val rejected =
            runBlocking { refused.nftWatch.approve(card(refused, core), account.id) { error("refreshed") } }
        assertEquals(163, JSONObject(rejected.single().json).getJSONObject("error").getInt("code"))
        assertTrue(core.watchedNfts().isEmpty())

        val approved = DappRequestSink(core, http = NftNode(account.address))
        var savedToken: String? = null
        val result =
            runBlocking {
                approved.nftWatch.approve(card(approved, core), account.id) {
                    savedToken = core.watchedNfts().single().tokenId
                }
            }
        assertTrue(JSONObject(result.single().json).getBoolean("result"))
        assertEquals("42", savedToken)
    }

    @Test
    fun withdrawDropsOwnershipReply() {
        val core = unlockedCore()
        val account = requireNotNull(core.activeAccount())
        val node = NftNode(account.address)
        val sink = DappRequestSink(core, http = node)
        val card = card(sink, core)
        node.beforeCall = {
            assertTrue(sink.cards.isEmpty())
            sink.pageGone()
        }
        val result = runBlocking { sink.nftWatch.approve(card, account.id) { error("refreshed") } }
        assertTrue(result.isEmpty())
        assertTrue(core.watchedNfts().isEmpty())
    }

    @Test
    fun expiryDropsOwnershipReply() {
        val clock = NftApprovalClock()
        val core = unlockedCore(clock)
        val account = requireNotNull(core.activeAccount())
        val node = NftNode(account.address)
        val sink = DappRequestSink(core, http = node)
        val card = card(sink, core)
        node.beforeCall = clock::expireApproval

        val result = runBlocking { sink.nftWatch.approve(card, account.id) { error("refreshed") } }
        assertEquals(113, JSONObject(result.single().json).getJSONObject("error").getInt("code"))
        assertTrue(sink.settleExpired().isEmpty())
        assertTrue(core.watchedNfts().isEmpty())
    }

    @Test
    fun closeDeniesWhenDisplayIsOff() {
        val core = unlockedCore()
        core.setNftsShown(false)
        val sink = DappRequestSink(core)
        val result = sink.deny(card(sink, core))
        assertEquals(113, JSONObject(result.single().json).getJSONObject("error").getInt("code"))
        assertTrue(core.watchedNfts().isEmpty())
    }

    private fun card(
        sink: DappRequestSink,
        core: WalletCore,
    ): DappRequestSink.Card {
        val request =
            DappRequest(
                "https://app.example.com",
                "0f8fad5b-d9cb-469f-a165-70867728950e",
                "wallet_watchAsset",
                """{"type":"ERC721","options":{"address":"0x99","tokenId":"42"}}""",
            )
        val network = requireNotNull(core.activeAccount()).network
        assertTrue(sink.answer(request, network) is DappRequestSink.Answer.Held)
        return sink.cards.single()
    }

    private fun unlockedCore(clock: HostClock? = null): WalletCore {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.cacheDir, UUID.randomUUID().toString())
        return WalletCore(dir.absolutePath, clock ?: DeviceClock(context.contentResolver)).apply {
            createWallet("a strong password", 12u)
            if (activeAccount() == null) addRegularAccount(NetworkId.MAINNET)
        }
    }
}

private class NftNode(
    private val owner: String,
) : PortfolioTransport {
    var beforeCall: (() -> Unit)? = null

    override suspend fun perform(request: HttpRequest): HttpOutcome {
        if (request.url.startsWith("https://indexer.example/")) {
            return answer(
                """[{"contract_address":"0x98","token_id":"43"},{"contract_address":"0x99","token_id":"42"}]""",
            )
        }
        return rpc(JSONObject(requireNotNull(request.body)))
    }

    private fun rpc(call: JSONObject): HttpOutcome {
        val id = call.getLong("id")
        if (call.getString("method") == "starknet_chainId") {
            return answer("""{"jsonrpc":"2.0","id":$id,"result":"0x534e5f4d41494e"}""")
        }
        beforeCall?.invoke()
        val contract = call.getJSONObject("params").getJSONObject("request").getString("contract_address")
        return if (contract.endsWith("98")) {
            HttpOutcome(0u, null, null, false)
        } else {
            answer("""{"jsonrpc":"2.0","id":$id,"result":["$owner"]}""")
        }
    }

    private fun answer(json: String) = HttpOutcome(200u, null, json.encodeToByteArray(), false)
}

/** Advances beyond the five-minute approval window while the wallet is still unlocked. */
private class NftApprovalClock : HostClock {
    @Volatile
    private var milliseconds = 1uL

    override fun monotonicMs(): ULong = milliseconds

    override fun bootId(): String = "nft-approval-test"

    fun expireApproval() {
        milliseconds = AFTER_EXPIRY
    }

    private companion object {
        const val AFTER_EXPIRY = 300_002uL
    }
}
