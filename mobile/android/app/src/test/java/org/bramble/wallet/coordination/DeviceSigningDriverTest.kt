package org.bramble.wallet.coordination

import kotlinx.coroutines.runBlocking
import org.bramble.core.AccountFamily
import org.bramble.core.AccountRecord
import org.bramble.core.MultisigDeviceSigningInterface
import org.bramble.core.MultisigDeviceStep
import org.bramble.core.NetworkId
import org.bramble.core.StepReply
import org.bramble.core.TransportFailure
import org.bramble.wallet.ledger.DeviceSigning
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [runDeviceSigning], the Ledger co-signature relay: each APDU goes to the device unread and its
 * answer back to the core, a refusal waits on the person, and a cancel on the sheet ends the
 * signature with nothing stored. The core and the sheet are fakes recording what crossed.
 */
class DeviceSigningDriverTest {
    private val apdu = byteArrayOf(0x5a, 0x02)
    private val answer = byteArrayOf(0x90.toByte(), 0x00)

    /** The core's side: a script of steps, recording each call. */
    private class Core(
        private val steps: ArrayDeque<MultisigDeviceStep>,
    ) : MultisigDeviceSigningInterface {
        val calls = mutableListOf<String>()

        override fun start(): MultisigDeviceStep = next("start")

        override fun reply(reply: ByteArray): MultisigDeviceStep = next("reply ${reply.size}")

        override fun transportFailure(failure: TransportFailure): MultisigDeviceStep = next("failure $failure")

        override fun retry(): MultisigDeviceStep = next("retry")

        private fun next(call: String): MultisigDeviceStep {
            calls += call
            return steps.removeFirst()
        }
    }

    /** The sheet: answers each APDU with [reply] (null is a cancel) and each refusal with [again]. */
    private class Sheet(
        private val reply: StepReply?,
        private val again: Boolean,
    ) : DeviceSigning {
        val asked = mutableListOf<String>()

        override suspend fun exchange(
            apdu: ByteArray,
            account: AccountRecord?,
        ): StepReply? = reply.also { asked += "apdu ${apdu.size}" }

        override suspend fun refused(
            reason: String,
            account: AccountRecord?,
        ): Boolean = again.also { asked += "refused $reason" }

        override fun finish() {
            asked += "finish"
        }
    }

    private fun steps(vararg steps: MultisigDeviceStep) = ArrayDeque(steps.toList())

    private fun ledgerAccount() =
        AccountRecord(
            id = "SN_SEPOLIA:0x1",
            network = NetworkId.SEPOLIA,
            family = AccountFamily.OPEN_ZEPPELIN,
            classHash = "0x1",
            accountIndex = 0u,
            address = "0x1",
            publicKey = "0x2",
            deploymentSalt = null,
            label = null,
            displayName = "Ledger 0",
            shortAddress = "0x1",
            typeLabel = null,
            authorizationShape = "stark-signer",
            groupId = null,
            active = true,
            hidden = false,
            imported = false,
            ledger = true,
        )

    @Test
    fun apdusRelayUntilSigned() =
        runBlocking {
            val core =
                Core(steps(MultisigDeviceStep.Device(apdu), MultisigDeviceStep.Signed("SN_SEPOLIA:0x1:0x2")))
            val sheet = Sheet(StepReply.Device(answer), again = true)
            assertTrue(runDeviceSigning(core, sheet, ledgerAccount()))
            assertEquals(listOf("start", "reply 2"), core.calls)
            assertEquals(listOf("apdu 2"), sheet.asked)
        }

    @Test
    fun refusalWaitsForTryAgain() =
        runBlocking {
            val core =
                Core(
                    steps(
                        MultisigDeviceStep.DeviceRetry("device-locked"),
                        MultisigDeviceStep.Device(apdu),
                        MultisigDeviceStep.Signed("id"),
                    ),
                )
            assertTrue(runDeviceSigning(core, Sheet(StepReply.Device(answer), again = true), ledgerAccount()))
            assertEquals(listOf("start", "retry", "reply 2"), core.calls)
        }

    @Test
    fun aCancelOnTheSheetStoresNothing() =
        runBlocking {
            val cancelled = Core(steps(MultisigDeviceStep.Device(apdu)))
            assertFalse(runDeviceSigning(cancelled, Sheet(null, again = true), ledgerAccount()))
            assertEquals(listOf("start"), cancelled.calls)
            val declined = Core(steps(MultisigDeviceStep.DeviceRetry("wrong-device")))
            assertFalse(runDeviceSigning(declined, Sheet(null, again = false), ledgerAccount()))
            assertEquals(listOf("start"), declined.calls)
        }

    @Test
    fun aTransportFailureGoesToTheCore() =
        runBlocking {
            val core = Core(steps(MultisigDeviceStep.Device(apdu), MultisigDeviceStep.Signed("id")))
            val sheet = Sheet(StepReply.DeviceFailure(TransportFailure.DISCONNECTED), again = true)
            assertTrue(runDeviceSigning(core, sheet, ledgerAccount()))
            assertEquals(listOf("start", "failure DISCONNECTED"), core.calls)
        }
}
