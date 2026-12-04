package org.bramble.wallet.coordination

import org.bramble.core.AccountFamily
import org.bramble.core.AccountRecord
import org.bramble.core.ArgentMultisigConfig
import org.bramble.core.ArgentMultisigPrediction
import org.bramble.core.Contact
import org.bramble.core.FeeAmount
import org.bramble.core.FeeUnit
import org.bramble.core.MultisigRecord
import org.bramble.core.NetworkId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The create flow's choices against `multisig-deploy-view.ts` (iOS `MultisigSignerSourcesTests`):
 * every local account (Braavos and Ledger included, family-labelled) and every keyed contact is
 * a co-signer source, first source of a key wins; the deployer list leaves Braavos out
 * (wallet-core v0.12.0 refuses it); a saved setup resumes at Approval; Fund's minimum rounds
 * the fee up to the six decimals it prints; and the funding list leaves Braavos out and starts on the
 * active account. The core's naming functions are stubbed, as the JVM suite has no native library.
 */
class MultisigSignerSourcesTest {
    private val family = { family: AccountFamily ->
        when (family) {
            AccountFamily.OPEN_ZEPPELIN -> "Bramble"
            AccountFamily.ARGENT -> "Ready"
            AccountFamily.BRAAVOS -> "Braavos"
        }
    }
    private val short = { key: String -> "short($key)" }

    private fun account(
        key: String,
        family: AccountFamily,
        ledger: Boolean = false,
        name: String = "Account",
    ) = AccountRecord(
        id = "SN_SEPOLIA:0xa${key.drop(2)}",
        network = NetworkId.SEPOLIA,
        family = family,
        classHash = "0x1",
        accountIndex = 0u,
        address = "0xa${key.drop(2)}",
        publicKey = key,
        deploymentSalt = null,
        label = null,
        displayName = name,
        shortAddress = "0xa…",
        typeLabel = null,
        authorizationShape = "stark-pair",
        groupId = null,
        active = false,
        hidden = false,
        imported = false,
        preFixReadyKey = false,
        ledger = ledger,
    )

    private fun contact(
        key: String?,
        label: String,
    ) = Contact(label, label, NetworkId.SEPOLIA, "0xc1", key, null)

    private fun record(
        id: String,
        deployed: Boolean,
    ) = MultisigRecord(
        id = id,
        network = NetworkId.SEPOLIA,
        address = "0x1",
        name = null,
        threshold = null,
        signerCount = 0u,
        signerPublicKeys = emptyList(),
        hasCurrentConfig = deployed,
        deployment =
            if (deployed) {
                null
            } else {
                val config = ArgentMultisigConfig(1u, listOf("0x11"))
                ArgentMultisigPrediction("0x1", "0x2", "0x0", emptyList(), config, emptyList())
            },
        localSignerAccountIds = emptyList(),
    )

    @Test
    fun everyAccountAndContactKey() {
        val accounts =
            listOf(
                account("0x11", AccountFamily.OPEN_ZEPPELIN, name = "Main"),
                account("0x22", AccountFamily.BRAAVOS, name = "Brave"),
                account("0x33", AccountFamily.ARGENT, ledger = true, name = "Device"),
            )
        val sources =
            MultisigSignerSources.participants(
                accounts,
                listOf(contact("0x44", "Bob"), contact(null, "No key"), contact("0x11", "Duplicate")),
                listOf("0x55", "0x44"),
                family,
                short,
            )
        assertEquals(listOf("0x11", "0x22", "0x33", "0x44", "0x55"), sources.map { it.publicKeyX })
        assertEquals(
            listOf(
                "Bramble account",
                "Braavos account",
                "Ready · Ledger account",
                "Saved contact",
                "Deployment setup",
            ),
            sources.map { it.source },
        )
        assertEquals("Main", sources[0].label)
        assertEquals("Signer short(0x55)", sources[4].label)
        assertEquals("Saved contact · Key short(0x44)", sources[3].sourceLine(short))
    }

    @Test
    fun braavosCannotDeploy() {
        val accounts =
            listOf(
                account("0x11", AccountFamily.OPEN_ZEPPELIN),
                account("0x22", AccountFamily.BRAAVOS),
                account("0x33", AccountFamily.ARGENT, ledger = true),
                account("0x44", AccountFamily.ARGENT),
            )
        val deployers = MultisigSignerSources.deployers(accounts, listOf("0x11", "0x22", "0x33"))
        assertEquals(listOf("0x11", "0x33"), deployers.map { it.publicKey })
    }

    @Test
    fun savedSetupResumesAtApproval() {
        assertTrue(MultisigSignerSources.resumesAtApproval(record("setup", deployed = false)))
        assertFalse(MultisigSignerSources.resumesAtApproval(record("joined", deployed = true)))
        assertFalse(MultisigSignerSources.resumesAtApproval(null))
    }

    @Test
    fun fundingMinimumRoundsUp() {
        val fee = FeeAmount("123400000000001", FeeUnit.FRI, "0.000123 STRK")
        assertEquals("0.000124 STRK", MultisigSignerSources.fundingMinimumText(fee))
        val whole = FeeAmount("1000000000000000000", FeeUnit.FRI, "1 STRK")
        assertEquals("1 STRK", MultisigSignerSources.fundingMinimumText(whole))
        assertFalse(MultisigSignerSources.funded("123400000000001", fee))
        assertTrue(MultisigSignerSources.funded("124000000000000", fee))
        assertFalse(MultisigSignerSources.funded(null, fee))
        val wei = FeeAmount("5", FeeUnit.WEI, "0.000000000000000005 ETH")
        assertEquals(wei.display, MultisigSignerSources.fundingMinimumText(wei))
        assertFalse(MultisigSignerSources.funded("100", wei))
    }

    @Test
    fun fundingSkipsBraavos() {
        val accounts =
            listOf(
                account("0x11", AccountFamily.OPEN_ZEPPELIN, name = "Main"),
                account("0x22", AccountFamily.BRAAVOS, name = "Brave"),
                account("0x33", AccountFamily.ARGENT, ledger = true, name = "Device"),
            )
        val sources = MultisigFunding.fundingSources(accounts)
        assertEquals(listOf("0x11", "0x33"), sources.map { it.publicKey })
        assertEquals("Device · Ready · Ledger", MultisigFunding.fundingLabel(sources[1], family))
        assertEquals(sources[1].id, MultisigFunding.defaultFundingSource(sources, sources[1].id))
        assertEquals(sources[0].id, MultisigFunding.defaultFundingSource(sources, accounts[1].id))
        assertNull(MultisigFunding.defaultFundingSource(emptyList(), null))
        val fee = FeeAmount("123400000000001", FeeUnit.FRI, "0.000123 STRK")
        assertEquals("0.000124", MultisigSignerSources.fundingAmount(fee))
        assertNull(MultisigSignerSources.fundingAmount(FeeAmount("5", FeeUnit.WEI, "5 wei")))
    }

    @Test
    fun signerCount() {
        assertEquals("1 signer", MultisigSignerSources.signerCount(1))
        assertEquals("3 signers", MultisigSignerSources.signerCount(3))
    }
}
