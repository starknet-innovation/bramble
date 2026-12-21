package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
import org.bramble.core.FeatureFlags
import org.bramble.core.LedgerAccountRequest
import org.bramble.core.LedgerKey
import org.bramble.core.LedgerScheme
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.bramble.core.WalletCore
import org.bramble.core.WalletStatus
import org.bramble.core.ledgerAccountCandidates
import org.bramble.wallet.security.BiometricVault
import org.bramble.wallet.security.DeviceClock
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/** The Android vault flows over the real core, with activity replies supplied by a fixture node. */
@RunWith(AndroidJUnit4::class)
class LedgerWalletTest {
    private val bramble =
        LedgerAccountRequest(NetworkId.SEPOLIA, AccountFamily.OPEN_ZEPPELIN, LedgerScheme.BRAMBLE, 0u, "0x1ed6e5")
    private val braavos
        get() =
            ledgerAccountCandidates(
                NetworkId.SEPOLIA,
                AccountFamily.BRAAVOS,
                listOf(
                    LedgerKey(
                        LedgerScheme.READY,
                        0u,
                        "0x64f0159222d0f6468f10db7eb536888f90432122d34336120d04fad77424a86",
                    ),
                ),
            ).single()

    @Test
    fun deployedBraavosCanBeSaved() {
        val node = ActivityNode(Chain.DEPLOYED)
        withStore {
            createLedgerWallet(PASSWORD, listOf(braavos.request), node)
            assertEquals(braavos.address, walletCore.activeAccount()?.address)
        }
        withStore {
            createLedgerWallet(PASSWORD, listOf(bramble), node)
            addLedgerAccounts(listOf(braavos.request), node)
            assertEquals(braavos.address, walletCore.activeAccount()?.address)
            assertEquals(true, walletCore.activeAccount()?.ledger)
        }
        assertEquals(2, node.batches)
    }

    @Test
    fun inactiveBraavosIsRefused() {
        for (chain in listOf(Chain.UNUSED, Chain.UNREACHABLE)) {
            val node = ActivityNode(chain)
            val message =
                if (chain == Chain.UNUSED) {
                    "No Braavos account found for this key."
                } else {
                    "Couldn't reach the network, try again"
                }
            withStore {
                val creation = runCatching { createLedgerWallet(PASSWORD, listOf(braavos.request), node) }
                assertEquals(message, describe(checkNotNull(creation.exceptionOrNull())))
                assertEquals(WalletStatus.NO_WALLET, walletCore.status())

                createLedgerWallet(PASSWORD, listOf(bramble), node)
                val argent = braavos.request.copy(family = AccountFamily.ARGENT)
                val addition = runCatching { addLedgerAccounts(listOf(argent, braavos.request), node) }
                assertEquals(message, describe(checkNotNull(addition.exceptionOrNull())))
                assertEquals(
                    setOf(AccountFamily.OPEN_ZEPPELIN, AccountFamily.ARGENT),
                    allRecords.map { it.family }.toSet(),
                )
                assertEquals(AccountFamily.ARGENT, walletCore.activeAccount()?.family)
            }
            assertEquals(2, node.batches)
        }
    }

    @Test
    fun existingFamiliesSkipReads() {
        val node = ActivityNode(Chain.UNREACHABLE)
        withStore {
            createLedgerWallet(PASSWORD, listOf(bramble, braavos.request.copy(family = AccountFamily.ARGENT)), node)
            val families = walletCore.accountRecords(NetworkId.SEPOLIA).map { it.family }.toSet()
            assertEquals(setOf(AccountFamily.OPEN_ZEPPELIN, AccountFamily.ARGENT), families)
        }
        assertEquals(0, node.batches)
    }

    private fun withStore(block: suspend WalletStore.() -> Unit) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val id = UUID.randomUUID().toString()
        val directory = File(context.cacheDir, id)
        val scope = CoroutineScope(Dispatchers.Main)
        try {
            runBlocking(Dispatchers.Main) {
                WalletCore(directory.absolutePath, DeviceClock(context.contentResolver)).use { core ->
                    val prefs = context.getSharedPreferences(id, 0)
                    val store =
                        WalletStore(
                            core,
                            prefs,
                            BiometricVault(context),
                            scope,
                            File(directory, "portfolio"),
                            FeatureFlags(directory.absolutePath),
                        )
                    // Add on Sepolia while Home is on Mainnet, so Home has no balances to refresh.
                    store.mutableNetwork.value = NetworkId.MAINNET
                    store.block()
                }
            }
        } finally {
            scope.cancel()
            directory.deleteRecursively()
        }
    }

    private enum class Chain { DEPLOYED, UNUSED, UNREACHABLE }

    private class ActivityNode(
        private val chain: Chain,
    ) : RpcTransport {
        var batches = 0
            private set

        override suspend fun send(
            requests: List<RpcRequest>,
            network: NetworkInfo,
        ): List<RpcResponse> {
            assertEquals(NetworkId.SEPOLIA, network.network)
            assertEquals("starknet_getClassHashAt", JSONObject(requests.first().body).getString("method"))
            assertTrue(requests.drop(1).all { JSONObject(it.body).getString("method") == "starknet_call" })
            batches += 1
            check(chain != Chain.UNREACHABLE) { "no endpoint reachable" }
            val classHash =
                if (chain == Chain.DEPLOYED) {
                    """"result":"0x123""""
                } else {
                    """"error":{"code":20,"message":"Contract not found"}"""
                }
            return requests.map { request ->
                val payload = if (request == requests.first()) classHash else """"result":["0x0","0x0"]"""
                RpcResponse(request.id, """{"jsonrpc":"2.0","id":${request.id},$payload}""")
            }
        }
    }

    private companion object {
        const val PASSWORD = "a strong password"
    }
}
