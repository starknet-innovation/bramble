package org.bramble.wallet.ui.wallet

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.launch
import org.bramble.core.coreInfo
import org.bramble.core.supportedNetworks
import org.bramble.wallet.NetworkPreference
import org.bramble.wallet.WalletStore
import org.bramble.wallet.allowances.AllowanceCopy
import org.bramble.wallet.browser.DappCopy
import org.bramble.wallet.design.BrambleCopy
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.MenuRow
import org.bramble.wallet.design.SegmentedControl
import org.bramble.wallet.design.ThemeChoice
import org.bramble.wallet.design.fillPress
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.hasRecoveryPhrase
import org.bramble.wallet.privacy.PrivacyCopy
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.privacy.ShadowAccounts
import org.bramble.wallet.privacy.shadowScopes
import org.bramble.wallet.securityCopy
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.setTheme
import org.bramble.wallet.switchNetwork
import org.bramble.wallet.ui.collectNetworkInfo
import org.bramble.wallet.ui.collectNetworkLabel

/**
 * Settings hub (`settings-views.ts` `settingsScreen`), port of the iOS `SettingsHubView`:
 * eyebrow-labelled groups. "This account" always offers Deploy account, whatever the deployment
 * state: the Deploy screen itself says "Account already deployed".
 */
@Composable
fun SettingsHubScreen(
    store: WalletStore,
    open: (WalletKey) -> Unit,
) {
    val skin = LocalSkin.current
    val info = remember { coreInfo() }
    // An in-memory vault read on each composition, so a scope recorded since shows the row.
    val shadowAccountsShown = ShadowAccounts.shown(store.shadowScopes(), PrivacyWrites.anyWrite)
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.md)) {
        Text("Settings", color = skin.text, style = textStyle(BrambleTypeScale.title, BrambleWeight.bold))
        Eyebrow("Accounts & networks")
        MenuGroup {
            MenuRow(BrambleIconName.WALLET, "Accounts & groups") { open(WalletKey.ManageAccounts) }
            MenuDivider()
            MenuRow(
                BrambleIconName.GLOBE,
                "Network",
                value = store.collectNetworkInfo().name,
            ) { open(WalletKey.Network) }
            MenuDivider()
            MenuRow(BrambleIconName.BOOK, "Address book") { open(WalletKey.AddressBook) }
            MenuDivider()
            MenuRow(BrambleIconName.USERS, "Shared accounts") { open(WalletKey.SharedAccounts) }
        }
        Eyebrow(SendCopy.settingsThisAccount)
        MenuGroup {
            MenuRow(BrambleIconName.ROCKET, SendCopy.settingsDeployRow) { open(WalletKey.Deploy) }
            if (PrivacyWrites.anyWrite) {
                MenuRow(BrambleIconName.LOCK, PrivacyCopy.unlockTitle) { open(WalletKey.PrivacyUnlock) }
            }
        }
        Eyebrow(AllowanceCopy.settingsSection)
        MenuGroup {
            MenuRow(BrambleIconName.LINK, DappCopy.sitesTitle) { open(WalletKey.ConnectedSites) }
            MenuDivider()
            MenuRow(BrambleIconName.COINS, AllowanceCopy.settingsRow) { open(WalletKey.Allowances) }
            if (shadowAccountsShown) {
                MenuDivider()
                MenuRow(BrambleIconName.SHIELD, DappCopy.shadowAccountsTitle) { open(WalletKey.ShadowAccounts) }
            }
        }
        Eyebrow("Preferences")
        MenuGroup {
            MenuRow(
                BrambleIconName.SETTINGS,
                "Appearance & currency",
                value = appearanceSummary(store),
            ) {
                open(WalletKey.Appearance)
            }
        }
        BackupAndSecuritySections(store, open)
        Text(
            "Bramble core ${info.coreVersion} · Krusty KMS ${info.krustyVersion}",
            color = skin.muted,
            textAlign = TextAlign.Center,
            style = textStyle(BrambleTypeScale.caption, mono = true),
            modifier = Modifier.fillMaxWidth().padding(top = BrambleSpace.sm),
        )
    }
}

/** "Backup & recovery" (only with a recovery phrase) and "Security", as iOS's `backupSection` and `securitySection`. */
@Composable
private fun BackupAndSecuritySections(
    store: WalletStore,
    open: (WalletKey) -> Unit,
) {
    val skin = LocalSkin.current
    // A Ledger-only wallet has no phrase to reveal, so it has no backup section.
    if (store.hasRecoveryPhrase) {
        Eyebrow("Backup & recovery")
        MenuGroup {
            MenuRow(BrambleIconName.LOCK, "Reveal recovery secrets", hint = PASSPHRASE_FIRST) { open(WalletKey.Reveal) }
        }
    }
    Eyebrow("Security")
    MenuGroup {
        MenuRow(
            BrambleIconName.SHIELD,
            BrambleCopy.securityTitle,
            value = securityValue(store),
        ) { open(WalletKey.Security) }
        MenuDivider()
        MenuRow(BrambleIconName.LOCK_KEYHOLE, "Lock wallet", chevron = false) { store.lock() }
        MenuDivider()
        MenuRow(
            BrambleIconName.ALERT,
            "Remove wallet from this device",
            tone = skin.danger,
            hint = PASSPHRASE_FIRST,
        ) { open(WalletKey.Remove) }
    }
}

/** The spoken hint on the rows whose screen re-asks for the vault passphrase. */
private const val PASSPHRASE_FIRST = "Asks for your passphrase first"

/** The Security row's value: "Fingerprint on" or "Passphrase only". */
@Composable
private fun securityValue(store: WalletStore): String {
    val security by store.security.collectAsState()
    return if (security.biometricEnabled) securityCopy(BrambleCopy.securityRowOn) else BrambleCopy.securityRowOff
}

/** `network`: the supported networks as an option list, the active one selected. */
@Composable
fun NetworkScreen(
    store: WalletStore,
    back: () -> Unit,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    val networks = remember { supportedNetworks() }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        val current by store.network.collectAsState()
        val label = NetworkPreference.label(current)
        FlowHeader("Network", subtitle = "Choose where the wallet operates", network = label, back = back)
        MenuGroup {
            networks.forEachIndexed { offset, network ->
                if (offset > 0) MenuDivider()
                val selected = network.network == current
                Row(
                    Modifier
                        .fillMaxWidth()
                        .semantics(mergeDescendants = true) { this.selected = selected }
                        .fillPress(
                            if (selected) skin.accentSoft else Color.Transparent,
                            skin.softPress,
                            RoundedCornerShape(BrambleRadius.lg),
                            pressedScale = 1f,
                        ) { scope.launch { runCatching { store.switchNetwork(network.network) } } }
                        .heightIn(min = BrambleLayout.networkRowMin)
                        .padding(horizontal = BrambleSpace.lg),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(BrambleLayout.rowTextGap)) {
                        Text(
                            network.name,
                            color = skin.text,
                            style = textStyle(BrambleTypeScale.row, BrambleWeight.medium),
                        )
                        Text(
                            NetworkPreference.chainLabel(network.network),
                            color = skin.muted,
                            style = textStyle(BrambleTypeScale.label, BrambleWeight.semibold, mono = true),
                        )
                    }
                    if (selected) BrambleIcon(BrambleIconName.CHECK, skin.accent)
                }
            }
        }
        Text(
            "Switching selects or derives an account on the target network.",
            color = skin.muted,
            style = textStyle(BrambleTypeScale.label),
        )
        RpcEndpointSettings(store)
        org.bramble.wallet.coordination
            .CoordinationRelaySettings(store)
        ProductAnalyticsSettings(store)
        ReliabilityDiagnosticsSettings(store)
    }
}

/** `appearance`: the Dark / Light theme segmented control. Dark is the default. */
@Composable
fun AppearanceScreen(
    store: WalletStore,
    back: () -> Unit,
) {
    Column(
        Modifier.fillMaxSize().padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        FlowHeader(
            "Appearance & currency",
            subtitle = "How the wallet looks and values assets",
            network = store.collectNetworkLabel(),
            back = back,
        )
        Eyebrow("Theme")
        SegmentedControl(
            listOf("Dark" to ThemeChoice.DARK, "Light" to ThemeChoice.LIGHT),
            store.theme.collectAsState().value,
            onSelect = store::setTheme,
        )
        // The extension's "Values" section of the same screen (`settings-views.ts`).
        val scope = androidx.compose.runtime.rememberCoroutineScope()
        Eyebrow("Values")
        SegmentedControl(
            listOf(
                "USD" to org.bramble.core.DisplayCurrency.USD,
                "EUR" to org.bramble.core.DisplayCurrency.EUR,
                "GBP" to org.bramble.core.DisplayCurrency.GBP,
            ),
            store.portfolio.currency
                .collectAsState()
                .value,
        ) { next -> scope.launch { store.portfolio.setCurrency(next) } }
        Text(
            "Prices and portfolio totals use this display currency. Token balances remain unchanged.",
            color = LocalSkin.current.muted,
            style = textStyle(BrambleTypeScale.caption),
        )
    }
}

/** The hub row's value: the theme, then the display currency's code. */
@Composable
private fun appearanceSummary(store: WalletStore): String {
    val theme = if (store.theme.collectAsState().value == ThemeChoice.LIGHT) "Light" else "Dark"
    return "$theme · ${store.portfolio.currency.collectAsState().value.name.uppercase()}"
}
