package org.bramble.wallet.privacy

import org.bramble.core.PrivacyCapabilities
import org.bramble.core.WalletCore
import org.bramble.core.privacyCapabilities
import org.bramble.wallet.BuildConfig

/**
 * Which STRK20 writes this build offers, twin of the iOS `PrivacyWrites`: the app core's
 * `strk20Capabilities()`, which the core's own write entries enforce, so a screen never offers a
 * write the core refuses. A release build takes them as the core ships them (all off until the
 * journeys and a mainnet smoke pass, docs/privacy.md §9). A debug build started with the boolean
 * extra [EXTRA] (or a test that sets [forced]) turns every write on in the core (registration,
 * shield, private send and unshield), so the journeys can be built and tested before the core
 * turns them on; a release core refuses the override.
 */
object PrivacyWrites {
    /** `adb shell am start -n org.bramble.wallet/.MainActivity --ez BrambleStrk20Writes true`. */
    const val EXTRA = "BrambleStrk20Writes"

    /** Every STRK20 write on: what the debug switch sets. */
    val ALL = PrivacyCapabilities(canRegister = true, canShield = true, canSendPrivately = true, canUnshield = true)

    /** The app's core, set once by `BrambleApplication`; null only in JVM tests that never set one. */
    @Volatile var core: WalletCore? = null

    /** Set only in a debug build; a release build refuses. Turns every write on (or back off) in [core]. */
    var forced = false
        set(value) {
            check(BuildConfig.DEBUG) { "STRK20 writes follow the core in a release build" }
            core?.let { apply(it, value) }
            field = value
        }

    /** Whether any write is offered, so a paused one can exist and Settings offers its unlock. */
    val anyWrite: Boolean
        get() = capabilities.let { it.canRegister || it.canShield || it.canSendPrivately || it.canUnshield }

    /** The capabilities every privacy surface branches on. */
    val capabilities: PrivacyCapabilities
        get() = core?.strk20Capabilities() ?: privacyCapabilities()

    /** The debug switch on [core]: every write on when [force], else the shipped ones. */
    fun apply(
        core: WalletCore,
        force: Boolean,
    ) = core.debugSetPrivacyCapabilities(if (force) ALL else privacyCapabilities())
}
