package org.bramble.wallet.coordination

import org.bramble.core.AccountFamily
import org.bramble.core.AccountRecord
import org.bramble.core.Contact
import org.bramble.core.FeeAmount
import org.bramble.core.FeeUnit
import org.bramble.core.MultisigRecord
import org.bramble.core.accountFamilyName
import org.bramble.wallet.ui.shortAddress
import java.math.BigInteger

/**
 * One public signer identity chosen for a multisig (iOS `MultisigParticipant`).
 *
 * @property publicKeyX the signer's public key, canonical.
 * @property label the name shown for the signer.
 * @property source where the key came from ("Ready account", "Saved contact", ...).
 * @property address the participant's account address, when known.
 */
internal data class MultisigParticipant(
    val publicKeyX: String,
    val label: String,
    val source: String,
    val address: String? = null,
)

/** "Ready account · Key 0x1234…abcd" under the name (`selectedSignerRow`), short keys by [short]. */
internal fun MultisigParticipant.sourceLine(short: (String) -> String = ::shortAddress): String =
    "$source · " + MultisigSetupCopy.participantKey.replace("{key}", short(publicKeyX))

/** FRI shown to six of eighteen decimals; a figure the user must hold rounds up to it. */
private val SHOWN_STEP: BigInteger = BigInteger.TEN.pow(12)

/** STRK's decimals, for the funding minimum's text. */
private const val STRK_DECIMALS = 18

/**
 * The create flow's choices, as `multisig-deploy-view.ts` makes them (iOS `MultisigSignerSources`):
 * which keys may be added as co-signers, which local accounts may deploy, where a flow resumes,
 * and how much STRK the predicted address must hold. Pure; the core's naming functions are
 * parameters so the JVM suite runs without the native library.
 */
internal object MultisigSignerSources {
    /**
     * `signerKeySources`: every local account on the network (Braavos and Ledger included,
     * "<family> account", with " · Ledger" for a device account), then address-book entries that
     * carry a public key, then any saved-setup key not already listed. The first source of a key wins.
     */
    fun participants(
        accounts: List<AccountRecord>,
        contacts: List<Contact>,
        deploymentKeys: List<String> = emptyList(),
        family: (AccountFamily) -> String = ::accountFamilyName,
        short: (String) -> String = ::shortAddress,
    ): List<MultisigParticipant> {
        val local =
            accounts.map {
                MultisigParticipant(
                    it.publicKey,
                    it.displayName,
                    MultisigSetupCopy.participantFamilyAccount.replace("{family}", familyLabel(it, family)),
                    it.address,
                )
            }
        val saved =
            contacts.mapNotNull { contact ->
                contact.publicKeyX?.let {
                    MultisigParticipant(it, contact.label, MultisigSetupCopy.participantSavedContact, contact.address)
                }
            }
        val setup = deploymentKeys.map { setupParticipant(it, short) }
        return (local + saved + setup).filter { it.publicKeyX.isNotEmpty() }.distinctBy { it.publicKeyX }
    }

    /** A saved-setup key no local account or contact names: "Signer 0x1234…abcd". */
    fun setupParticipant(
        key: String,
        short: (String) -> String = ::shortAddress,
    ) = MultisigParticipant(
        key,
        MultisigSetupCopy.participantSignerLabel.replace("{key}", short(key)),
        MultisigSetupCopy.participantDeploymentSetup,
    )

    /** `accountFamilyName`, with " · Ledger" for a device account: "Ready · Ledger". */
    fun familyLabel(
        account: AccountRecord,
        family: (AccountFamily) -> String = ::accountFamilyName,
    ): String = family(account.family) + if (account.ledger) " · Ledger" else ""

    /**
     * The local accounts that may sign for deployment: those whose key is in the signer set. The
     * extension also offers Braavos here, but wallet-core v0.12.0's `save_multisig_setup` only
     * accepts a non-Braavos deployer (`local_public_keys`), so mobile leaves Braavos out rather
     * than offer a choice the core refuses.
     */
    fun deployers(
        accounts: List<AccountRecord>,
        signerKeys: List<String>,
    ): List<AccountRecord> =
        // ponytail: Braavos stays out until the wallet-core pin moves past v0.12.0; the fix is on
        // wallet-core branch `parity/multisig-extension-match`. Drop the BRAAVOS check here then.
        accounts.filter { it.family != AccountFamily.BRAAVOS && it.publicKey in signerKeys }

    /** Where a flow opens: Approval for a saved, undeployed setup (`initialStage`), else Participants. */
    fun resumesAtApproval(record: MultisigRecord?): Boolean = record?.deployment != null

    /** `signerCountText`: "1 signer", "2 signers". */
    fun signerCount(count: Int): String =
        (if (count == 1) MultisigSetupCopy.deploySignerCountOne else MultisigSetupCopy.deploySignerCountMany)
            .replace("{count}", count.toString())

    /**
     * `deploymentFundingMinimum`: the reviewed fee rounded up to the precision Fund prints, in
     * base units; null when the fee is not a readable FRI amount.
     */
    fun fundingMinimum(fee: FeeAmount): BigInteger? {
        val raw = fee.maxSpend.toBigIntegerOrNull()?.takeIf { fee.unit == FeeUnit.FRI && it.signum() >= 0 }
        return raw
            ?.add(SHOWN_STEP - BigInteger.ONE)
            ?.divide(SHOWN_STEP)
            ?.multiply(SHOWN_STEP)
    }

    /** The funding minimum as Send's amount text ("0.000124"); null when the fee is not readable FRI. */
    fun fundingAmount(fee: FeeAmount): String? =
        fundingMinimum(fee)
            ?.toBigDecimal()
            ?.movePointLeft(STRK_DECIMALS)
            ?.stripTrailingZeros()
            ?.toPlainString()

    /** `deploymentFundingMinimumText`: "0.000124 STRK", or the fee's own text when it is not FRI. */
    fun fundingMinimumText(fee: FeeAmount): String = fundingAmount(fee)?.let { "$it STRK" } ?: fee.display

    /** Whether [balance] (STRK base units) covers the funding minimum, so Deploy can follow Fund. */
    fun funded(
        balance: String?,
        fee: FeeAmount,
    ): Boolean {
        val held = balance?.toBigIntegerOrNull()
        val minimum = fundingMinimum(fee)
        return held != null && minimum != null && held >= minimum
    }
}

/** "Fund from" (`fundingAccounts` in `multisig-deploy-view.ts`; iOS `MultisigFunding`). */
internal object MultisigFunding {
    /**
     * `fundingAccounts`: the local accounts that may fund, Braavos left out as the extension does
     * (whether this wallet can sign for one is only known from a live read at submission).
     */
    fun fundingSources(accounts: List<AccountRecord>): List<AccountRecord> =
        accounts.filter { it.family != AccountFamily.BRAAVOS }

    /** The account first selected under "Fund from": the active one when it may fund, else the first. */
    fun defaultFundingSource(
        sources: List<AccountRecord>,
        active: String?,
    ): String? = (sources.firstOrNull { it.id == active } ?: sources.firstOrNull())?.id

    /** A "Fund from" option: "Main · Ready · Ledger". */
    fun fundingLabel(
        account: AccountRecord,
        family: (AccountFamily) -> String = ::accountFamilyName,
    ): String = "${account.displayName} · ${MultisigSignerSources.familyLabel(account, family)}"
}
