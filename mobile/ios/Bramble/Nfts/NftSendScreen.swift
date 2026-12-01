import BrambleCore
import SwiftUI

/// Runs the NFT preflight, then uses the existing Send driver, cost, confirmation and receipt.
struct NftSendScreen: View {
    @Environment(WalletStore.self) private var store
    let item: NftGalleryItem
    let account: AccountRecord
    let done: (Bool) -> Void
    let viewActivity: () -> Void
    @State private var model: SendFlowModel?
    @State private var recipient = ""
    @State private var preparing = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Send.stageGap) {
            if let model {
                let close = { done(model.stage == .submitted) }
                FlowHeader(title: "Send NFT", network: store.networkLabel) {
                    switch model.stage {
                    case .review:
                        model.back()

                    case .authorizing, .broadcasting, .confirming:
                        break

                    default:
                        close()
                    }
                }
                switch model.stage {
                case .recipient, .details:
                    SendOriginCard(account: account)
                    StatusLine(text: nftName(item))
                    BrambleField(
                        label: SendCopy.toRowLabel,
                        placeholder: "Starknet address",
                        text: $recipient,
                        mono: true,
                        invalid: error != nil,
                        hint: error
                    )
                    .disabled(preparing)
                    .onChange(of: recipient) { error = nil }
                    PillButton(SendCopy.reviewLabel, icon: .send) { preparing = true }
                        .disabled(preparing || recipient.isEmpty)
                    if preparing { ProgressView() }

                case .review:
                    if let review = model.review { reviewPanel(model, review: review) }

                case .reviewing, .authorizing, .broadcasting, .confirming:
                    SendWorkingView()

                case .pending, .submitted, .failed:
                    SendOutcomeView(model: model, done: close, viewActivity: viewActivity, nft: true)
                }
            }
        }
        // The view owns the preflight, so leaving it cancels the read before a plan can open.
            .onAppear { model = store.makeSendModel() }
            .onDisappear { model?.close() }
            .task(id: preparing) {
                if preparing, let model { await prepare(model) }
            }
            .onChange(of: model?.stage) { _, stage in
                if stage == .submitted { Task { await store.refreshNftGallery(accountId: account.id) } }
            }
    }

    private func reviewPanel(_ model: SendFlowModel, review: TransferReview) -> some View {
        Group {
            SendOriginCard(account: account)
            Text(recipient).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
            ForEach(model.reviewedCalls, id: \.contractAddress) { call in
                StatusLine(text: call.summary)
                Text(call.contractAddress).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
            }
            SendCostBox(cost: SendReviewCopy.cost(review)) { Task { await model.retryFee() } }
            SendRisksPanel(messages: model.callRisks + (review.requiresDeployment ? [SendCopy.deployNote] : []))
            StatusLine(text: model.reviewBlock, tone: .danger)
            PillButton(SendCopy.confirmLabel, icon: .check) {
                guard store.activeRecord?.id == account.id, store.nftsVisible else { return }
                Task {
                    store.scheduleIdleLock()
                    await model.confirm()
                    store.portfolio.reloadActivity()
                }
            }
            .disabled(!review.canConfirm || store.activeRecord?.id != account.id || !store.nftsVisible)
        }
    }

    private func prepare(_ model: SendFlowModel) async {
        defer { preparing = false }
        error = nil
        guard store.nftsVisible, store.activeRecord?.id == account.id, item.network == account.network,
              let canonical = validateRecipient(input: recipient) else {
            error = SendCopy.invalidRecipient
            return
        }
        recipient = canonical
        do {
            let transfer = try store.core.prepareNftTransfer(
                accountId: account.id,
                contract: item.contract,
                tokenId: item.tokenId,
                recipient: canonical,
                tokens: store.portfolio.preferences
            )
            _ = await store.portfolio.endpoints.drive(transfer, on: model.network)
            guard !Task.isCancelled, store.activeRecord?.id == account.id, store.nftsVisible else { return }
            let feeBalance = store.portfolio.scope?.accountId == account.id ? store.balances["STRK"] : nil
            let plan = try transfer.plan(feeBalance: feeBalance)
            await model.reviewNft(plan)
        } catch let NftError.Refused(reason) {
            error = FriendlyError.message(reason)
        } catch {
            self.error = "Couldn't review the NFT transfer."
        }
    }
}
