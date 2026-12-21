package org.bramble.wallet.ui.wallet

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.bramble.core.AccountGroup
import org.bramble.core.groupIcons
import org.bramble.wallet.WalletStore
import org.bramble.wallet.coordination.MultisigCopy
import org.bramble.wallet.createGroup
import org.bramble.wallet.deleteGroup
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.CheckRow
import org.bramble.wallet.design.Disclosure
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.FilterChip
import org.bramble.wallet.design.IconButton
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.networkName
import org.bramble.wallet.toggleMember
import org.bramble.wallet.ui.collectAccounts
import org.bramble.wallet.updateGroup

/** The create panel's slot in the one-open-panel accordion (`CREATE_GROUP_PANEL`). */
private const val CREATE_PANEL = "__create__"

/** How long the armed delete waits for its confirming second tap. */
private const val DELETE_CONFIRM_MS = 3_000L

/**
 * The manage screen's "Groups" accordion, port of the iOS `GroupsSection` (`group-members.ts`): a
 * leading "Create a group" panel, then one panel per group with its rename/icon/delete controls and
 * a checklist of every account across networks. One panel is open at a time; with no groups yet
 * the create panel starts open. Every rule is the core's.
 */
@Composable
internal fun GroupsSection(store: WalletStore) {
    // Null means "not chosen yet"; "" means everything was closed on purpose.
    var expanded by remember { mutableStateOf<String?>(null) }
    val groups = store.collectAccounts().groups
    val open = expanded ?: if (groups.isEmpty()) CREATE_PANEL else null
    val toggle = { id: String -> expanded = if (open == id) "" else id }
    Eyebrow("Groups")
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        Disclosure(
            "Create a group",
            open == CREATE_PANEL,
            { toggle(CREATE_PANEL) },
            icon = BrambleIconName.PLUS,
        ) { NewGroupForm(store) { expanded = null } }
        groups.forEach { group ->
            val count = group.accountIds.size
            Disclosure(
                group.name,
                open == group.id,
                { toggle(group.id) },
                detail = "$count account${if (count == 1) "" else "s"}",
                icon = groupIcon(group.icon),
            ) { GroupEditor(store, group) }
        }
    }
}

/** Group create: a name and an icon from the core's `groupIcons()` (the extension's `GROUP_ICONS`). */
@Composable
private fun NewGroupForm(
    store: WalletStore,
    created: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var icon by remember { mutableStateOf("folder") }
    GroupFields(name, { name = it }, icon, { icon = it }, label = "New group name")
    PillButton(
        "Create group",
        kind = PillKind.SECONDARY,
        icon = BrambleIconName.PLUS,
        busy = store.busy.collectAsState().value,
    ) {
        if (name.isBlank()) {
            store.showToast("Enter a group name")
        } else {
            scope.launch {
                if (store.createGroup(name, icon)) {
                    name = ""
                    created()
                }
            }
        }
    }
}

/** One open group: its member count and delete, rename and re-icon, and membership across every network. */
@Composable
private fun GroupEditor(
    store: WalletStore,
    group: AccountGroup,
) {
    val scope = rememberCoroutineScope()
    var name by remember(group.id, group.name) { mutableStateOf(group.name) }
    var icon by remember(group.id, group.icon) { mutableStateOf(group.icon) }
    var saving by remember { mutableStateOf(false) }
    val count = group.accountIds.size
    Row(verticalAlignment = Alignment.CenterVertically) {
        Eyebrow("$count member${if (count == 1) "" else "s"}", Modifier.weight(1f))
        DeleteGroupButton(store, group)
    }
    GroupFields(name, { name = it }, icon, { icon = it }, label = "Group name")
    PillButton(
        "Save changes",
        kind = PillKind.SECONDARY,
        icon = BrambleIconName.CHECK,
        busy = saving,
        enabled = name.isNotBlank() && (name != group.name || icon != group.icon),
    ) {
        saving = true
        scope.launch {
            store.updateGroup(group.id, name, icon)
            saving = false
        }
    }
    val allRecords = store.collectAccounts().allRecords
    if (allRecords.isEmpty()) StatusLine("No accounts yet. Add one above to start bucketing.")
    allRecords.forEach { record ->
        CheckRow(
            "${record.displayName} · ${record.shortAddress} · ${networkName(record)}",
            checked = record.id in group.accountIds,
            onCheckedChange = { scope.launch { store.toggleMember(record.id, group.id) } },
        )
    }
}

/** `data-remove-group`: a danger icon button that asks for a second tap before deleting. */
@Composable
private fun DeleteGroupButton(
    store: WalletStore,
    group: AccountGroup,
) {
    val scope = rememberCoroutineScope()
    var armed by remember(group.id) { mutableStateOf(false) }
    LaunchedEffect(armed) {
        if (armed) {
            delay(DELETE_CONFIRM_MS)
            armed = false
        }
    }
    IconButton(
        BrambleIconName.X,
        if (armed) MultisigCopy.intentsTapAgain else "Delete ${group.name}",
        tint = LocalSkin.current.danger,
    ) {
        if (armed) {
            // Disarm first, so a third quick tap cannot delete twice.
            armed = false
            scope.launch { store.deleteGroup(group.id) }
        } else {
            armed = true
        }
    }
}

/** The flat name field and the icon picker a group form shares. */
@Composable
private fun GroupFields(
    name: String,
    setName: (String) -> Unit,
    icon: String,
    setIcon: (String) -> Unit,
    label: String,
) {
    BrambleField(
        label = label,
        placeholder = "Group name",
        value = name,
        onValueChange = { if (it.length <= NAME_LIMIT) setName(it) },
        kind = SecretKind.ADDRESS,
    )
    Row(
        Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.xs),
    ) {
        groupIcons().forEach { glyph ->
            FilterChip(null, groupIcon(glyph), glyph == icon, description = "Icon $glyph") { setIcon(glyph) }
        }
    }
}
