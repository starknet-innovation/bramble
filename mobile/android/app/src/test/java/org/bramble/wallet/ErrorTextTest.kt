package org.bramble.wallet

import org.bramble.core.CoreException
import org.bramble.wallet.design.BrambleCopy
import org.bramble.wallet.privacy.PrivacyCopy
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * `describe` gives the iOS wording for every core error and never echoes anything else; the
 * vault-security strings come from the generated copy.
 */
class ErrorTextTest {
    @Test
    fun mapsCoreErrorsToIosWording() {
        assertEquals("Incorrect passphrase", describe(CoreException.WrongPassword()))
        // The JVM suite has no native core, so the core's `redactEndpoints` is stood in for here.
        assertEquals("Invalid recovery phrase", describe(CoreException.InvalidInput("invalid recovery phrase")) { it })
        assertEquals("A wallet already exists on this device", describe(CoreException.WalletExists()))
        assertEquals("The wallet is locked", describe(CoreException.Locked()))
        // An earlier private write, whether unlock can clear it or not, reads the pause line.
        val held = "an earlier private transaction is still unresolved"
        assertEquals(PrivacyCopy.unlockBody, describe(CoreException.Strk20PriorWriteUnresolved(held)))
        assertEquals(PrivacyCopy.unlockBody, describe(CoreException.Strk20PriorWriteInFlight(held)))
        assertEquals(
            "This multisig isn't deployed. Removing it deletes the setup needed to deploy it. " +
                "Press again to remove it.",
            describe(CoreException.MultisigRemovalUnconfirmed("confirm removal of an undeployed Argent multisig")),
        )
        assertEquals(
            "This contact is saved with different keys. Remove it first if you mean to replace them.",
            describe(CoreException.InvalidInput("Contact keys changed")),
        )
        val generic = "Something went wrong. Try again."
        assertEquals(generic, describe(CoreException.NoWallet()))
        assertEquals(generic, describe(CoreException.Storage("remove vault")))
        assertEquals(generic, describe(CoreException.Kms("sign")))
        assertEquals(generic, describe(CoreException.Rpc("bad id")))
        assertEquals(generic, describe(CoreException.BiometricUnavailable()))
        assertEquals(generic, describe(IllegalStateException("typed secret words")))
    }

    @Test
    fun passThroughTextIsRedacted() {
        // A core refusal is the one text `describe` passes through; it goes through the core's
        // `redactEndpoints` (stood in for: the JVM suite has no native core; CoreBridgeTest runs
        // the real one), so an override URL carrying a key never reaches the screen.
        val seen = mutableListOf<String>()
        val text =
            describe(CoreException.InvalidInput("refused https://rpc.example/v0_10/KEY")) {
                seen += it
                it.replace("https://rpc.example/v0_10/KEY", "[endpoint]")
            }
        assertEquals(listOf("Refused https://rpc.example/v0_10/KEY"), seen)
        assertEquals("Refused [endpoint]", text)
    }

    @Test
    fun throttleShowsMinutesAndSeconds() {
        assertEquals("Too many attempts. Try again in 0:30.", describe(CoreException.Throttled(30_000uL)))
        assertEquals("Too many attempts. Try again in 1:59.", throttledText(118_001))
        assertEquals("Too many attempts. Try again in 1:00:00.", throttledText(3_600_000))
    }

    @Test
    fun namesFingerprintAndIdleWindow() {
        assertEquals(
            "Fingerprint changed on this device. Enter your passphrase, then turn it on again in Security.",
            describe(CoreException.BiometricInvalidated()),
        )
        assertEquals("Unlock with fingerprint", securityCopy(BrambleCopy.unlockWithBiometry))
        assertEquals("After 30 minutes idle", securityCopy(BrambleCopy.autoLockIdle))
    }
}
