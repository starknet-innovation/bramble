package org.bramble.wallet.browser

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.window.SecureFlagPolicy
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.select
import org.bramble.wallet.ui.collectAccounts
import org.bramble.wallet.ui.collectNetworkMultisigs
import org.bramble.wallet.ui.wallet.AccountRow
import org.bramble.wallet.visible

// ponytail: the extension has no tap delay; 500 ms against a page timing a tap onto Connect.
private const val ARM_DELAY_MS = 500L

/**
 * The connection card (the extension's `approval-connect-card.ts`), as iOS `ConnectSheet`: the
 * site, its warnings, the account it would see, and Cancel before Connect. The core shares the
 * active account, so choosing another account switches to it first. A blocked site can only be
 * cancelled; only a decision closes the sheet. [decide] gets the approved account's id (echoed as
 * `reviewed_account_id`), or null; [leave] cancels and closes the browser, so a site that keeps
 * asking cannot hold the person here. With a multisig presented, the card shows it and Connect
 * shares it; while the saved choice cannot be opened, Connect waits until the person picks one.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConnectSheet(
    store: WalletStore,
    sink: DappRequestSink,
    card: DappRequestSink.Card,
    leave: () -> Unit,
    decide: (String?) -> Unit,
) {
    val skin = LocalSkin.current
    var armed by remember(card.id) { mutableStateOf(false) }
    LaunchedEffect(card.id) {
        delay(ARM_DELAY_MS)
        armed = true
    }
    val shared = sharedAccountId(store, sink)
    val busy by store.busy.collectAsState()
    ModalBottomSheet(
        onDismissRequest = { /* Only Cancel or Connect closes it. */ },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { false }),
        shape = RoundedCornerShape(topStart = BrambleRadius.xl, topEnd = BrambleRadius.xl),
        containerColor = skin.panel,
        contentColor = skin.text,
        properties =
            ModalBottomSheetProperties(
                securePolicy = SecureFlagPolicy.Inherit,
                shouldDismissOnBackPress = false,
            ),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = BrambleSpace.xl, vertical = BrambleSpace.md),
            verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
        ) {
            Eyebrow(DappCopy.connectTitle)
            Text(
                card.origin,
                color = skin.text,
                style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold, mono = true),
            )
            card.warnings.forEach { StatusLine(it, if (card.blocked) StatusTone.DANGER else StatusTone.MUTED) }
            PresentedAccountPicker(store, sink)
            PresentedAccount(store, sink)
            StatusLine(DappCopy.connectShares)
            StatusLine(DappCopy.connectNoFee)
            Decisions(connectable = armed && !card.blocked && shared != null && !busy, leave = leave) { connect ->
                decide(if (connect) shared else null)
            }
        }
    }
}

/**
 * The account the card shows: a spinner while the presented multisig loads, the presented
 * multisig's address, else this network's accounts to choose from.
 */
@Composable
private fun PresentedAccount(
    store: WalletStore,
    sink: DappRequestSink,
) {
    val multisigs = store.collectNetworkMultisigs()
    val presented = sink.multisig.presented
    val multisig = presented.presentedMultisig(multisigs)
    when {
        presented.multisigLoading(
            multisigs,
            store.network.collectAsState().value,
        ) -> CircularProgressIndicator(color = LocalSkin.current.muted)

        multisig != null -> DappAddress(multisig.address)

        else -> AccountChoices(store)
    }
}

/**
 * The account Connect shares and echoes as `reviewed_account_id`: the presented multisig, else the
 * active account; none while the saved choice cannot be opened.
 */
@Composable
private fun sharedAccountId(
    store: WalletStore,
    sink: DappRequestSink,
): String? {
    val presented = sink.multisig.presented
    val multisigs = store.collectNetworkMultisigs()
    val network by store.network.collectAsState()
    val active = store.collectAccounts().active
    if (presented == DappPresented.Unreadable || presented.multisigLoading(multisigs, network)) return null
    return presented.presentedMultisig(multisigs)?.id ?: active?.id
}

/** The accounts on this network; choosing one makes it active, the one the core shares. */
@Composable
private fun AccountChoices(store: WalletStore) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    val accounts by store.accounts.collectAsState()
    val active = accounts.active
    val visible = accounts.records.visible()
    Text(
        DappCopy.connectAccount,
        color = skin.muted,
        style = textStyle(BrambleTypeScale.label, BrambleWeight.semibold),
    )
    if (visible.isEmpty()) StatusLine(DappCopy.connectSelectAccount)
    visible.forEach { record ->
        val selected = record.id == active?.id
        AccountRow(record, selected) {
            if (!selected) scope.launch { store.select(record.id) }
        }
    }
}

/** Cancel before Connect ([connectable] enables it), then Leave site. [decide] gets true for Connect. */
@Composable
private fun Decisions(
    connectable: Boolean,
    leave: () -> Unit,
    decide: (Boolean) -> Unit,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        PillButton(DappCopy.connectCancel, Modifier.weight(1f), kind = PillKind.SECONDARY) { decide(false) }
        PillButton(
            DappCopy.connectAction,
            Modifier.weight(1f),
            icon = BrambleIconName.CHECK,
            enabled = connectable,
        ) { decide(true) }
    }
    PillButton(DappCopy.leaveSite, Modifier.fillMaxWidth(), kind = PillKind.GHOST, onClick = leave)
}
