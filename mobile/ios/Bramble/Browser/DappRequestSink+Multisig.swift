import BrambleCore
import Foundation

/// A presented multisig (wallet-core `docs/dapp-host.md`, "A presented multisig"): which account
/// sites see, and a threshold-above-1 card's proposal. The core gates, reviews and stores every
/// step; this only moves the bytes it asks for and never signs.
extension DappRequestSink {
    /// The account sites see in place of the active one.
    enum Presented: Equatable {
        case active
        /// The saved multisig with this id; it is presented only while the active account is on
        /// its network, so a host resolves it against that network's multisigs.
        case multisig(String)
        /// The selection file exists but cannot be opened: sites see no account.
        case unreadable
    }

    /// The presented multisig among `multisigs` (the active network's), or nil for the active account.
    func presentedMultisig(in multisigs: [MultisigRecord]) -> MultisigRecord? {
        guard case let .multisig(id) = presented else { return nil }
        return multisigs.first { $0.id == id }
    }

    /// Whether the presented multisig is on `network` but not yet in `multisigs` (the list still
    /// loading after an unlock, a lock or a network switch): a card then waits and never falls back
    /// to the vault account. A multisig on another network is not presented (the core shows the
    /// active account), so that is not loading.
    func presentedMultisigLoading(in multisigs: [MultisigRecord], network: NetworkId) -> Bool {
        guard case let .multisig(id) = presented else { return false }
        let label = network == .mainnet ? "SN_MAIN" : "SN_SEPOLIA"
        return id.hasPrefix(label + ":") && !multisigs.contains { $0.id == id }
    }

    /// Presents `multisigId` to sites, or the active account again when nil (which also replaces a
    /// selection file that cannot be opened). Throws the core's refusal (locked, an unknown id).
    func present(_ multisigId: String?, shown: NetworkId) throws {
        defer { walletChanged(shown: shown) }
        try core.setSelectedMultisig(multisigId: multisigId)
    }

    /// After any wallet change sites can see (`accountsChanged`): re-reads the presented account,
    /// then the open page's accounts.
    func walletChanged(shown: NetworkId) {
        readPresented()
        page.refresh(shown: shown)
    }

    /// A presented multisig's stored threshold on an invoke card, nil for a vault account's.
    nonisolated static func multisigThreshold(_ kind: DappCard) -> UInt32? {
        guard case let .invoke(_, _, _, _, _, threshold) = kind else { return nil }
        return threshold
    }

    /// Above threshold 1, after `invoke` returned `.multisigRead(read)`: runs the authority read on
    /// the card's network, then the proposal the core hands back, which stores the calls for the
    /// other signers and signs and sends nothing. Returns the page's answer ("Multisig proposal
    /// saved. It was not submitted.", or the core's refusal) and whether the proposal was stored.
    func propose(
        _ card: Card,
        read: MultisigAuthorityRead,
        network: NetworkId
    ) async -> (settled: [Settled], saved: Bool) {
        let info = endpointNetwork(network, wallet: core)
        // ponytail: one endpoint (the person's override first); the core hands over one read object.
        if let url = info.rpcUrls.compactMap(URL.init(string:)).first {
            await ChainReads.run(read, at: url, via: rpc)
        }
        switch proposeInvoke(card, read: read) {
        case let .settled(settled):
            return (finish(settled), false)

        // ponytail: `signer_account_id` is not offered here; the person co-signs from the multisig's
        // pending list. Follow-up: offer it on the card (`multisig_intent_read`, then
        // `sign_multisig_intent`, or `sign_multisig_intent_on_device` for a Ledger member).
        case let .multisigProposal(proposal, _):
            _ = try? await MultisigTxDriver.run(proposal, network: info, transport: rpc)
            // Ended short of storing it: closed, so the page is answered rather than left waiting.
            let saved = proposal.intent() != nil
            if !saved { proposal.cancel() }
            return (settleInvoke(card), saved)

        case .plan, .multisigRead:
            return ([], false)
        }
    }

    /// The first error message among `settled`, as the core gave it, for the card to show.
    nonisolated static func message(_ settled: [Settled]) -> String? {
        settled.lazy.compactMap { item in
            let object = try? JSONSerialization.jsonObject(with: Data(item.json.utf8)) as? [String: Any]
            return (object?["error"] as? [String: Any])?["message"] as? String
        }.first
    }
}
