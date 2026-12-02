package org.bramble.wallet.privacy

import org.bramble.core.PrivacyCapabilities
import org.bramble.core.privacyCapabilities
import org.bramble.wallet.BuildConfig

/**
 * Which STRK20 writes this build offers, twin of the iOS `PrivacyWrites`. A release build takes
 * the core's [privacyCapabilities] as they are (all off until the journeys and a mainnet smoke
 * pass, docs/privacy.md §9). A debug build started with the boolean extra [EXTRA] (or a test that
 * sets [forced]) turns registration and shield on, so the journeys can be built and tested before
 * the core turns them on; private send and unshield stay as the core says.
 */
object PrivacyWrites {
    /** `adb shell am start -n org.bramble.wallet/.MainActivity --ez BrambleStrk20Writes true`. */
    const val EXTRA = "BrambleStrk20Writes"

    /** Set only in a debug build; a release build refuses. */
    var forced = false
        set(value) {
            check(BuildConfig.DEBUG) { "STRK20 writes follow the core in a release build" }
            field = value
        }

    /** The capabilities every privacy surface branches on. */
    val capabilities: PrivacyCapabilities
        get() = withOverride(privacyCapabilities(), BuildConfig.DEBUG && forced)

    /** [core] with registration and shield turned on when [force]. */
    fun withOverride(
        core: PrivacyCapabilities,
        force: Boolean,
    ): PrivacyCapabilities = if (force) core.copy(canRegister = true, canShield = true) else core
}
