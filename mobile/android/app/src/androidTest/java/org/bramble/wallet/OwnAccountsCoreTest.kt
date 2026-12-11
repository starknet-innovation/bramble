package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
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
 * recovery refuses an own import.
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

    private companion object {
        const val PASSWORD = "a strong password"
        const val PHRASE = "habit hope tip crystal because grunt nation idea electric witness alert like"
    }
}
