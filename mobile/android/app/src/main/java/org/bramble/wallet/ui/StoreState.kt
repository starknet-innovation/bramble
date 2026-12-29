package org.bramble.wallet.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import org.bramble.core.ActivityContact
import org.bramble.core.MultisigRecord
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.TrackedToken
import org.bramble.wallet.AccountsSnapshot
import org.bramble.wallet.FeatureFlagStore
import org.bramble.wallet.NetworkPreference
import org.bramble.wallet.WalletStore
import org.bramble.wallet.endpointNetwork
import org.bramble.wallet.portfolio.PortfolioStore
import org.bramble.wallet.ui.wallet.activityContacts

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

/** The multisigs of the network on screen: just after a switch the list can still hold the last network's. */
@Composable
fun WalletStore.collectNetworkMultisigs(): List<MultisigRecord> {
    val shown by network.collectAsState()
    return coordination.multisigs
        .collectAsState()
        .value
        .filter { it.network == shown }
}

/** [PortfolioStore.tracked], recomposing on a scope change and on Show or Add (its preferences revision). */
@Composable
fun PortfolioStore.collectTracked(): List<TrackedToken> {
    val scope by scope.collectAsState()
    val revision by preferencesRevision.collectAsState()
    return remember(scope, revision) { tracked }
}

/** [activityContacts] over the collected accounts, network and address book, for the Activity feed's names. */
@Composable
fun WalletStore.collectActivityContacts(): List<ActivityContact> =
    activityContacts(
        collectAccounts().records,
        network.collectAsState().value,
        coordination.contacts.collectAsState().value,
    )

/** [FeatureFlagStore.enabled] over the collected snapshots, so a screen redraws when a flag flips. */
@Composable
fun FeatureFlagStore.collectEnabled(
    flag: String,
    network: NetworkId,
): Boolean = enabled(flag, network, snapshots.collectAsState().value)
