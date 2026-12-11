package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
import org.bramble.core.AddressLookup
import org.bramble.core.CoreException
import org.bramble.core.NetworkId
import org.bramble.core.RecoverySelection
import org.bramble.core.RpcResponse
import org.bramble.core.WalletCore
import org.bramble.core.supportedNetworks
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

/**
 * "Find my other accounts" over the real core, twin of the iOS `OwnAccountsTests`: a held row is
 * listed but never picked, an own import adds and activates the pick, and a vault still in first-run
 * recovery refuses an own import. Then the address finder (A15b/c) against [AddressLookupNode]
 * answering `extension-address-import.jsonl`'s "argent on this wallet's ladder".
 */
@RunWith(AndroidJUnit4::class)
class OwnAccountsCoreTest {
    /** Every probed address undeployed and unfunded, as an unused phrase reads on a live node. */
    private val quietNode =
        RpcTransport { requests, _ ->
            requests.map { request ->
                val payload =
                    if (JSONObject(request.body).getString("method") == "starknet_getClassHashAt") {
                        """"error":{"code":20,"message":"Contract not found"}"""
                    } else {
                        """"result":["0x0","0x0"]"""
                    }
                RpcResponse(request.id, """{"jsonrpc":"2.0","id":${request.id},$payload}""")
            }
        }

    private val sepolia = supportedNetworks().first { it.network == NetworkId.SEPOLIA }
    private val mainnet = supportedNetworks().first { it.network == NetworkId.MAINNET }

    private fun core(): WalletCore {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.cacheDir, UUID.randomUUID().toString())
        return WalletCore(dir.absolutePath, DeviceClock(context.contentResolver))
    }

    private fun selectOz(index: UInt) = RecoverySelection(AccountFamily.OPEN_ZEPPELIN, index, null)

    @Test
    fun ownImportSkipsHeldRows() =
        runBlocking {
            val core = core()
            core.importWallet(PASSWORD, PHRASE)
            core.restoreRecoveredAccounts(NetworkId.SEPOLIA, listOf(selectOz(0u)))
            val driver = RecoveryScanDriver(core, quietNode)
            driver.start(sepolia)
            assertTrue(driver.complete)
            val held = driver.candidates.first { it.family == AccountFamily.OPEN_ZEPPELIN && it.accountIndex == 0u }
            assertTrue(held.alreadyAdded)
            assertFalse(held.selectable)
            assertFalse(held.autoSelect)
            assertFalse(driver.toggle(held))
            assertFalse(held.key in driver.selected)

            // An unused index past 0 is listed only when asked for by hand.
            driver.scan(sepolia, 1u)
            val next = driver.candidates.first { it.family == AccountFamily.OPEN_ZEPPELIN && it.accountIndex == 1u }
            assertTrue(driver.toggle(next))
            val added = core.importOwnAccounts(NetworkId.SEPOLIA, driver.selections)
            assertEquals(listOf(next.address), added.map { it.address })
            assertEquals(next.address, core.activeAccount()?.address)
        }

    @Test
    fun pendingVaultRefusesOwnImport() {
        val core = core()
        core.importWallet(PASSWORD, PHRASE)
        val refused =
            assertThrows(CoreException.InvalidInput::class.java) {
                core.importOwnAccounts(NetworkId.SEPOLIA, listOf(selectOz(0u)))
            }
        assertEquals("finish finding your accounts first", refused.reason)
    }

    /** The capture's "argent on this wallet's ladder" row. */
    private fun found(): JSONObject {
        val assets = InstrumentationRegistry.getInstrumentation().context.assets
        return assets
            .open("extension-address-import.jsonl")
            .bufferedReader()
            .useLines { lines ->
                lines.map(::JSONObject).first { it.optString("name") == "argent on this wallet's ladder" }
            }
    }

    /** A Mainnet wallet holding OpenZeppelin 0, as the extension's capture starts from. */
    private fun mainnetCore(): WalletCore =
        core().apply {
            importWallet(PASSWORD, PHRASE)
            restoreRecoveredAccounts(NetworkId.MAINNET, listOf(selectOz(0u)))
        }

    private fun node(
        row: JSONObject,
        owners: (String) -> String,
    ) = AddressLookupNode(row.getString("address"), row.getJSONObject("reading").getString("classHash"), owners)

    @Test
    fun foundAccountIsReproved() =
        runBlocking {
            val core = mainnetCore()
            val row = found()
            val owner = row.getJSONObject("reading").getString("ownerPublicKey")
            val account = row.getJSONObject("answer").getJSONObject("candidate").getJSONObject("account")
            val (primary, witness) =
                AddressLookup(core, NetworkId.MAINNET, row.getString("address")).use {
                    it.primaryRpcUrls() to it.witnessRpcUrl()
                }
            val node = node(row) { owner }
            val driver = RecoveryScanDriver(core, node)
            val title = row.getJSONObject("row").getString("title")
            assertEquals("Found $title.", driver.find(row.getString("address"), mainnet))
            val pick = driver.candidates.first { it.byAddress }
            assertTrue(pick.key in driver.selected)
            assertEquals(account.getString("address"), driver.selections.first().address)

            assertEquals(1, driver.restore(mainnet) { network, picks -> core.importOwnAccounts(network, picks).size })
            val ownerReads = node.posts.count { it.url == witness && it.method == "starknet_getClassHashAt" }
            assertEquals("the write looked the address up again", 2, ownerReads)
            val record = core.allAccountRecords().first { it.address == account.getString("address") }
            assertEquals(account.getString("id"), record.id)

            // Witness bodies went to the witness alone; primary bodies never did.
            val posted = node.posts.filter { it.method != "starknet_chainId" }
            assertFalse(witness in primary)
            assertTrue(posted.all { it.url == witness || it.url in primary })
            assertFalse(posted.any { it.url == witness && it.selector == AddressLookupNode.GET_GUARDIAN })
            assertTrue(posted.any { it.url in primary && it.selector == AddressLookupNode.GET_GUARDIAN })
            assertTrue(posted.any { it.url in primary && it.method == "starknet_getClassHashAt" })
        }

    @Test
    fun refusedReproofWritesNothing() =
        runBlocking {
            val core = mainnetCore()
            val row = found()
            val owner = row.getJSONObject("reading").getString("ownerPublicKey")
            val witness = AddressLookup(core, NetworkId.MAINNET, row.getString("address")).use { it.witnessRpcUrl() }
            var flipped = false
            val node = node(row) { url -> if (flipped && url == witness) "0x123" else owner }
            val driver = RecoveryScanDriver(core, node)
            driver.find(row.getString("address"), mainnet)
            assertEquals(1, driver.selections.size)
            // The witness now disagrees: the proof the write takes again is refused.
            flipped = true
            val before = core.allAccountRecords().size
            var writes = 0
            val refused =
                assertThrows(CoreException::class.java) {
                    runBlocking { driver.restore(mainnet) { _, _ -> ++writes } }
                }
            assertEquals(
                "Couldn't confirm this account. Try again.",
                recoveryFailure(refused, "Account recovery failed"),
            )
            assertEquals(0, writes)
            assertEquals(before, core.allAccountRecords().size)
            val witnessReads = node.posts.count { it.url == witness && it.method == "starknet_getClassHashAt" }
            assertEquals("one lookup to find, one to prove again, no retry", 2, witnessReads)
            assertFalse(driver.restoring)
        }

    @Test
    fun restartDuringRestoreDropsWrite() =
        runBlocking {
            val core = mainnetCore()
            val row = found()
            val owner = row.getJSONObject("reading").getString("ownerPublicKey")
            val node = node(row) { owner }
            val driver = RecoveryScanDriver(core, node)
            driver.find(row.getString("address"), mainnet)
            assertEquals(1, driver.selections.size)
            // A network switch or leaving the screen restarts the search while the write proves again.
            node.beforeNextSend = { driver.cancel() }
            var writes = 0
            assertThrows(RestoreInterrupted::class.java) {
                runBlocking { driver.restore(mainnet) { _, _ -> ++writes } }
            }
            assertEquals(0, writes)
            assertTrue(driver.selections.isEmpty())
        }

    @Test
    fun disagreeingSourcesWriteNothing() =
        runBlocking {
            val core = mainnetCore()
            val row = found()
            val owner = row.getJSONObject("reading").getString("ownerPublicKey")
            val witness = AddressLookup(core, NetworkId.MAINNET, row.getString("address")).use { it.witnessRpcUrl() }
            val driver = RecoveryScanDriver(core, node(row) { url -> if (url == witness) "0x123" else owner })
            val before = core.allAccountRecords().size
            assertEquals("Couldn't confirm this account. Try again.", driver.find(row.getString("address"), mainnet))
            assertTrue(driver.found.isEmpty())
            assertTrue(driver.selections.isEmpty())
            assertEquals(before, core.allAccountRecords().size)
        }

    private companion object {
        const val PASSWORD = "a strong password"
        const val PHRASE = "habit hope tip crystal because grunt nation idea electric witness alert like"
    }
}
