package org.bramble.wallet.send

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.bramble.core.AccountRecord
import org.bramble.core.DisplayCurrency
import org.bramble.core.GaslessFee
import org.bramble.core.GaslessOffer
import org.bramble.core.NetworkInfo
import org.bramble.core.PriceBook
import org.bramble.core.ReviewFlag
import org.bramble.core.SendException
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.TransferPlan
import org.bramble.core.TransferRequest
import org.bramble.core.TransferReview
import org.bramble.core.TxStatus
import org.bramble.core.WalletCore
import org.bramble.core.formatTokenAmount
import org.bramble.wallet.RpcClient
import org.bramble.wallet.RpcPost

/**
 * The Send journey's UI state, mirroring iOS `SendFlowModel`: every protocol decision is the
 * core plan's; this tracks the screen and the typed input. An edit drops the plan.
 *
 * [SendHooks.notice] carries the outcome toast: `true` for a confirmation (the store's success
 * tone), `false` for a transaction that was not confirmed (an error).
 */
class SendFlowModel(
    internal val core: WalletCore,
    /** The network the journey sends on; its tokens are the ones offered. */
    val network: NetworkInfo,
    /** The sending account; the core signs by its id. */
    val account: AccountRecord,
    internal val balances: Map<String, String>,
    internal val hooks: SendHooks = SendHooks(),
    /** The token to open on (a token screen's Send), or null for STRK; the flow still starts at the recipient. */
    startToken: String? = null,
    /** The tracked tokens on this network the review warns about paying (`trustedTokenAddresses`). */
    private val trackedTokens: List<String> = emptyList(),
    /** How each plan step's bytes move: the store's chain transport (a fixture node in tests). */
    internal val transport: RpcPost = RpcClient.https,
    /**
     * The wallet's price cache and display currency, which price the send's activity record as it
     * is written (`withSubmittedPrice`); null records it without a price.
     */
    private val pricing: Pair<PriceBook, DisplayCurrency>? = null,
    /** The gasless path's host half; null turns it off (mobile/docs/gasless.md). */
    internal val gasless: GaslessDriver? = null,
) {
    /** The screen the journey shows, in the extension's order. */
    enum class Stage {
        /** Typing or picking the recipient. */
        RECIPIENT,

        /** Choosing the token: "Tokens you can send", the platform's own screen for the dropdown. */
        ASSET,

        /** Entering the amount. */
        DETAILS,

        /** The core plan is estimating the fee for review. */
        REVIEWING,

        /** The plan's review, waiting for Confirm. */
        REVIEW,

        /** Confirmed; the plan is signing. */
        AUTHORIZING,

        /** The signed write is being posted. */
        BROADCASTING,

        /** Sent; waiting for the chain to accept it. */
        CONFIRMING,

        /** Sent, but not yet confirmed when the plan stopped checking. */
        PENDING,

        /** Accepted or pre-confirmed by the chain. */
        SUBMITTED,

        /** Refused, rejected, reverted or interrupted; [failureMessage] says which. */
        FAILED,
    }

    /** The current screen. */
    var stage by mutableStateOf(Stage.RECIPIENT)
        internal set

    /** The recipient field's text, as typed (untrusted until the core validates it). */
    var recipientInput by mutableStateOf("")
        internal set

    /** Why the typed recipient was refused, or null. */
    var recipientError by mutableStateOf<String?>(null)
        internal set

    /** The core-canonicalised recipient address, once accepted. */
    var recipient by mutableStateOf<String?>(null)
        internal set

    /**
     * The name of the row the recipient was picked from, or matched (one of the person's accounts
     * or a saved contact); null for an address typed fresh. Names only ever come from the person's
     * own rows, never from the typed text, and the review keeps the real address beside them.
     */
    var recipientLabel by mutableStateOf<String?>(null)
        internal set

    /**
     * The Starknet-name readout under the field (`#send-recipient-note`): "Resolving …" while the
     * read runs, then why it did not commit. Any keystroke retires it.
     */
    var recipientNote by mutableStateOf<String?>(null)
        internal set

    /** True while a typed Starknet name is being resolved (`StarkNameLookup.kt`). */
    var resolvingName by mutableStateOf(false)
        internal set

    /**
     * Set when the recipient came from a resolved Starknet name (`recipientResolvedFrom`): the review
     * shows the full address and warns when [ResolvedName.isNew].
     */
    var resolvedName by mutableStateOf<ResolvedName?>(null)
        internal set

    /**
     * The review's facts about a name-resolved recipient.
     *
     * @property isNew no listed contact or account has its address (`isNewResolvedRecipient`).
     */
    data class ResolvedName(
        val isNew: Boolean,
    )

    /** The token to send: [startToken] when this network has it, else STRK, else the first token. */
    var token by mutableStateOf(
        network.tokens.firstOrNull { it.address == startToken }
            ?: network.tokens.firstOrNull { it.symbol == "STRK" }
            ?: network.tokens.first(),
    )
        internal set

    /** The amount field's text, with a decimal comma turned into a point. */
    var amount by mutableStateOf("")
        internal set

    /** Why the amount was refused, or null. */
    var amountError by mutableStateOf<String?>(null)
        internal set

    /** The core plan's review of the transfer, while one is open. */
    var review by mutableStateOf<TransferReview?>(null)
        private set

    /** Why the review cannot be confirmed (a poisoned address, no fee), or null. */
    var reviewBlock by mutableStateOf<String?>(null)
        private set

    /** The transaction hash once a write has been sent (or the core reports one). */
    var hash by mutableStateOf<String?>(null)
        internal set

    /** The explorer link for [hash] from the finished plan, or null. */
    var explorerUrl by mutableStateOf<String?>(null)
        internal set

    /** The failure copy shown on [Stage.FAILED]. */
    var failureMessage by mutableStateOf<String?>(null)
        internal set

    /** The tokens the core offers to pay the network fee in, when the review found STRK short. */
    var gaslessOffers by mutableStateOf<List<GaslessOffer>>(emptyList())
        internal set

    /**
     * The failure is an unknown outcome (a write whose answer was lost or says it may have landed): "Status
     * unknown", and Activity rather than a re-send.
     */
    var outcomeUnknown by mutableStateOf(false)
        internal set

    /**
     * Opened to fund a multisig deployment (`completeTo: "multisig-deploy"`): the receipt finishes
     * back at that deployment, as `bindTransferExits` does.
     */
    var completesDeployment = false

    /** The receipt's finishing button (`#send-home`). */
    val finishLabel: String get() = finishLabel(completesDeployment)

    internal var driver: SendDriver? = null

    /** The open review's gasless choice, while the core offers one. */
    internal var gaslessFee: GaslessFee? = null

    /** The relay's hash once a gasless send went out; its status is read through the core. */
    internal var relayedHash: String? = null

    /** The flow header's title for [stage]. */
    val title: String get() =
        // An unknown outcome did not fail, so the header names the operation only.
        if (stage == Stage.FAILED && outcomeUnknown) {
            SendCopy.titleRecipient
        } else {
            when (stage) {
                Stage.RECIPIENT -> SendCopy.titleRecipient
                Stage.ASSET -> SendCopy.tokensYouCanSend
                Stage.DETAILS, Stage.REVIEWING -> SendCopy.titleDetails
                Stage.REVIEW -> SendCopy.titleReview
                Stage.AUTHORIZING -> SendCopy.titleAuthorizing
                Stage.BROADCASTING -> SendCopy.titleBroadcasting
                Stage.CONFIRMING -> SendCopy.titleConfirming
                Stage.PENDING -> SendCopy.titlePending
                Stage.SUBMITTED -> SendCopy.titleSubmitted
                Stage.FAILED -> SendCopy.titleFailed
            }
        }

    /** Base-unit balance of the selected token, or null while unread. */
    val rawBalance: String? get() = balances[token.symbol]

    /** "Balance <amount> SYMBOL", or "Balance unavailable" while unread. */
    val balanceLine: String get() {
        val raw = rawBalance ?: return SendCopy.balanceUnavailable
        val text =
            runCatching { formatTokenAmount(raw, token.decimals, 4u) }.getOrNull() ?: return SendCopy.balanceUnavailable
        return "${SendCopy.balancePrefix}$text ${token.symbol}"
    }

    internal var nftSend = false
    internal val reviewedCalls get() = driver?.plan?.reviewedCalls().orEmpty()
    internal val callRisks get() =
        driver
            ?.plan
            ?.riskFlags()
            .orEmpty()
            .map { it.message }

    /**
     * Checks the amount, has the core prepare a transfer plan, and runs it to its review. A
     * refused amount, recipient or account shows why and opens no plan.
     */
    suspend fun reviewSend() {
        val invalidAmount = amountProblem(amount, token.decimals)
        val to = recipient
        when {
            invalidAmount != null -> {
                amountError = invalidAmount
            }

            to == null -> {
                stage = Stage.RECIPIENT
            }

            else -> {
                dropPlan()
                val plan = prepare(to) ?: return
                // Before Confirm: the core reads the cached, fresh price only when it writes the record.
                pricing?.let { (prices, currency) -> plan.priceWith(prices, currency) }
                startReview(plan)
                offerGasless()
            }
        }
    }

    /** A new core plan for sending [amount] to [to], or null after showing why the core refused. */
    private fun prepare(to: String): TransferPlan? =
        try {
            core.prepareTransfer(
                TransferRequest(
                    network.network,
                    account.id,
                    token.address,
                    to,
                    amount,
                    balances["STRK"],
                    trackedTokens,
                ),
            )
        } catch (_: SendException.InvalidRecipient) {
            recipientError = SendCopy.invalidRecipient
            stage = Stage.RECIPIENT
            null
        } catch (_: SendException) {
            amountError = SendCopy.amountInvalid
            null
        }

    /** Re-probes the endpoints and asks the plan for a new fee estimate; only from the review. */
    suspend fun retryFee() {
        val driver = driver ?: return
        if (stage != Stage.REVIEW) return
        driver.releaseEndpoint()
        // A new estimate voids the offers made for the old one.
        gaslessFee = null
        gaslessOffers = emptyList()
        stage = Stage.REVIEWING
        settle { driver.run(StepReply.RetryEstimate) }
        if (!nftSend) offerGasless()
    }

    /** Confirms the reviewed transfer: the plan signs and posts it once, then watches it. */
    suspend fun confirm() {
        val driver = driver ?: return
        if (stage != Stage.REVIEW || review?.canConfirm != true) return
        stage = Stage.AUTHORIZING
        settle {
            driver.run(StepReply.Confirm) { step ->
                if (step is SendStep.Rpc && step.isWrite && stage == Stage.AUTHORIZING) stage = Stage.BROADCASTING
            }
        }
    }

    /** Asks the plan to check a pending transaction's status again. */
    suspend fun checkAgain() {
        relayedHash?.let { if (stage == Stage.PENDING) return watch(it) }
        val driver = driver ?: return
        stage = Stage.CONFIRMING
        settle { driver.run(StepReply.CheckAgain) }
    }

    /** Closes and forgets the open plan and its review; the next Review opens a new one. */
    internal fun dropPlan() {
        driver?.plan?.cancel()
        driver = null
        review = null
        reviewBlock = null
        gaslessFee = null
        gaslessOffers = emptyList()
        relayedHash = null
        outcomeUnknown = false
    }

    internal suspend fun settle(run: suspend () -> SendStep) {
        // Held here because a lock or dismissal drops `driver` while the step is in flight.
        val plan = driver?.plan
        try {
            handle(run())
        } catch (ignored: SendException) {
            // A refused step (`PlanClosed` after a lock, `OutOfOrder`) ends the journey closed. If
            // a signed write may already have left, the core says which and with what hash.
            fail(plan?.interruptedFailure() ?: SendFailure(SendFailureCode.LOCKED, null))
        }
    }

    private suspend fun handle(step: SendStep) {
        when (step) {
            is SendStep.Review -> {
                val current =
                    driver?.plan?.currentReview() ?: return fail(SendFailure(SendFailureCode.NODE_ERROR, null))
                review = current
                reviewBlock =
                    when {
                        current.flags.contains(ReviewFlag.ADDRESS_POISONING) -> SendCopy.poisonedBlock
                        !current.canConfirm -> SendCopy.feeUnavailableBlock
                        else -> null
                    }
                stage = Stage.REVIEW
            }

            is SendStep.Broadcast -> {
                hash = step.hash
                stage = Stage.CONFIRMING
                driver?.let { handle(it.run(StepReply.Proceed)) }
            }

            is SendStep.Finished -> {
                finish(step)
            }

            is SendStep.Failed -> {
                fail(step.failure)
            }

            else -> {
                // Rpc and Wait steps never reach here: the driver handles them.
            }
        }
    }

    private fun finish(step: SendStep.Finished) {
        hash = step.hash
        explorerUrl = step.explorerUrl
        when (step.status) {
            TxStatus.ACCEPTED -> {
                stage = Stage.SUBMITTED
                hooks.notice(SendCopy.toastConfirmed, true)
            }

            TxStatus.PRECONFIRMED -> {
                stage = Stage.SUBMITTED
                hooks.notice(SendCopy.toastPreconfirmed, true)
            }

            TxStatus.PENDING -> {
                stage = Stage.PENDING
            }

            TxStatus.REJECTED -> {
                failureMessage = SendCopy.rejectedMessage
                stage = Stage.FAILED
                hooks.notice(SendCopy.toastNotConfirmed, false)
            }

            TxStatus.REVERTED -> {
                failureMessage = SendCopy.revertedMessage
                stage = Stage.FAILED
                hooks.notice(SendCopy.toastNotConfirmed, false)
            }
        }
    }

    private fun fail(failure: SendFailure) {
        failureMessage = SendFailureText.message(failure)
        hash = failure.hash ?: hash
        if (SendFailureText.mayHaveReachedChain(failure.code)) outcomeUnknown = true
        driver = null
        stage = Stage.FAILED
    }
}
