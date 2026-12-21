package org.bramble.wallet.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import org.bramble.core.NetworkInfo
import org.bramble.wallet.AccountsSnapshot
import org.bramble.wallet.NetworkPreference
import org.bramble.wallet.WalletStore
import org.bramble.wallet.endpointNetwork

// Compose reads of values the store derives from its flows (#1251). The store exposes StateFlow, so
// a screen that shows a derived value collects the flow it comes from, and recomposes on a change.

/** The header's network label ("Starknet" or "Sepolia"); recomposes on a network switch. */
@Composable
fun WalletStore.collectNetworkLabel(): String = NetworkPreference.label(network.collectAsState().value)

/** [WalletStore.networkInfo] for the network on screen; recomposes on a network switch. */
@Composable
fun WalletStore.collectNetworkInfo(): NetworkInfo = endpointNetwork(network.collectAsState().value, walletCore)

/** [WalletStore.accounts] as last read; recomposes when the core's account state changes. */
@Composable
fun WalletStore.collectAccounts(): AccountsSnapshot = accounts.collectAsState().value
