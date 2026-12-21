package org.bramble.wallet.ui.wallet

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import org.bramble.core.MultisigRecord
import org.bramble.core.multisigLimits
import org.bramble.wallet.WalletStore
import org.bramble.wallet.coordination.describeRefusal
import org.bramble.wallet.coordination.renameShared
import org.bramble.wallet.design.AccountAvatar
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.ui.CopyButton
import org.bramble.wallet.ui.shortAddress

/** The drawer's and header's name for an unnamed shared account. */
private const val UNNAMED = "Multisig account"

/**
 * "Shared accounts" in Manage (`multisigNameRow` in `account-names.ts`, audit A7), twin of the iOS
 * `SharedAccountNamesSection`: one name field per shared account on this network, each saved
 * through `wallet.renameMultisig`. An empty name clears it, and the account falls back to
 * "Multisig account". Renders nothing without one.
 */
@Composable
internal fun SharedAccountNames(store: WalletStore) {
    LaunchedEffect(Unit) { store.coordination.refresh() }
    val multisigs by store.coordination.multisigs.collectAsState()
    if (multisigs.isEmpty()) return
    Eyebrow("Shared accounts")
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.md)) {
        multisigs.forEach { record -> SharedAccountNameRow(store, record) }
    }
}

/** One shared account's name form; the id comes from the row, never from the selection. */
@Composable
private fun SharedAccountNameRow(
    store: WalletStore,
    record: MultisigRecord,
) {
    val scope = rememberCoroutineScope()
    val limit = multisigLimits().nameLength.toInt()
    var name by remember(record.id) { mutableStateOf(record.name ?: "") }
    var failure by remember(record.id) { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    // The short address keeps two unnamed accounts apart for a screen reader.
    val accessible = "$UNNAMED ${shortAddress(record.address)}"
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(BrambleSpace.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AccountAvatar(record.address)
            BrambleField(
                null,
                UNNAMED,
                name,
                { name = it.take(limit) },
                Modifier.weight(1f),
                kind = SecretKind.ADDRESS,
                spokenLabel = "Name for $accessible",
            )
        }
        AddressLine(store, record.address, accessible)
        PillButton(
            "Save",
            Modifier.semantics { contentDescription = "Save name for $accessible" },
            kind = PillKind.SECONDARY,
            icon = BrambleIconName.CHECK,
            busy = saving,
        ) {
            scope.launch {
                saving = true
                runCatching { store.coordination.renameShared(record.id, name) }
                    .onSuccess {
                        failure = null
                        store.showNotice(it)
                    }.onFailure {
                        store.showToast("Name update failed")
                        failure = describeRefusal(it)
                    }
                saving = false
            }
        }
        StatusLine(failure, StatusTone.DANGER)
    }
}

/** The short address with its copy control and the "Multisig" tag. */
@Composable
private fun AddressLine(
    store: WalletStore,
    address: String,
    accessible: String,
) {
    val skin = LocalSkin.current
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            shortAddress(address),
            color = skin.muted,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold, mono = true),
        )
        CopyButton(store, address, "Copy $accessible address")
        Text("Multisig", color = skin.muted, style = textStyle(BrambleTypeScale.caption))
    }
}
