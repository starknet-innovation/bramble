package org.bramble.wallet

import android.app.Application
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.MainScope
import org.bramble.core.FeatureFlags
import org.bramble.core.WalletCore
import org.bramble.wallet.ledger.LedgerBleDriver
import org.bramble.wallet.ledger.LedgerBleScanner
import org.bramble.wallet.ledger.LedgerGattLink
import org.bramble.wallet.ledger.LedgerLinkException
import org.bramble.wallet.ledger.LedgerSigner
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.security.BiometricVault
import org.bramble.wallet.security.DeviceClock

/**
 * Owns the process-wide Rust core, which reads time only from the monotonic [DeviceClock]. Leaving
 * the foreground ends the session: `store.lock()` wipes UI state on the main thread and locks the
 * core on a background dispatcher, and any core call still running when that happens drops its
 * result (see [SessionGuard]). Coming back re-checks the biometric key and the idle deadline.
 * Remote feature flags refresh only while the app is in the foreground ([FeatureFlagStore]).
 */
class BrambleApplication : Application() {
    /**
     * The process-wide store, built on the main thread by [onCreate] before any activity reads it.
     * The vault lives in `noBackupFilesDir`: app-private, excluded from backup and device transfer.
     */
    val store: WalletStore by lazy {
        val directory = noBackupFilesDir.resolve("vault").absolutePath
        val core = WalletCore(directory, DeviceClock(contentResolver))
        PrivacyWrites.core = core
        WalletStore(
            core,
            getSharedPreferences("bramble", MODE_PRIVATE),
            BiometricVault(this),
            MainScope(),
            noBackupFilesDir.resolve("portfolio"),
            FeatureFlags(directory),
        )
    }

    override fun onCreate() {
        super.onCreate()
        val walletStore = store
        // The one Ledger signer every plan's device steps go to, for the life of the process.
        val scanner = LedgerBleScanner(this)
        LedgerSigner.shared =
            LedgerSigner(scanner) { ledger ->
                val device = scanner.device(ledger) ?: throw LedgerLinkException.Failed()
                LedgerGattLink(this, device).apply { connect() }.let(::LedgerBleDriver)
            }
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStop(owner: LifecycleOwner) {
                    walletStore.flags.background()
                    walletStore.lock()
                }

                override fun onStart(owner: LifecycleOwner) {
                    walletStore.onForeground()
                    walletStore.flags.foreground()
                }
            },
        )
    }
}
