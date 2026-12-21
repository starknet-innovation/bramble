import BrambleCore
import Foundation

/// A co-owner's relay invite (the extension's invite card, `multisig-strk20-relay.ts`; wallet-core
/// `privacy/callsets/relay_round.rs`): the typed-data round of a relay that asks the multisig for
/// public token approvals. Another co-owner's wallet prepares it; this wallet only reviews, signs
/// and shares it back. The coordination sync imports a `kind: "relay"` package from a saved current
/// co-signer; the core binds it to the live signer set, decodes its review ("Token approval", the
/// account, network, each approval and the relayer, never the sender's label) and drops one whose
/// window closed, so a reload no longer lists it. See mobile/docs/multisig-privacy.md §12.4.
extension MultisigStrk20Actions {
    /// Whether this build offers an invite's Sign and Share: wallet-core maps relay sign and share
    /// to `canShield` (#361).
    static func invitesWrite(_ capabilities: PrivacyCapabilities) -> Bool { capabilities.canShield }

    /// An invite's Sign: this wallet's fragment over the hash the core recomputes from the typed data.
    func sign(_ invite: Strk20RelayInviteReview) {
        run(.card(invite.id)) { model in
            let read = try await model.authority()
            let walletCore = model.core, id = invite.id, tokens = model.preferences()
            let now = UInt64(Date().timeIntervalSince1970)
            let signed = try await model.firstSigner { signer in
                try walletCore.signMultisigStrk20Relay(
                    id: id, signerAccountId: signer, read: read, tokens: tokens, now: now
                )
            }
            return Self.signedLine(signed.signed, threshold: signed.threshold)
        }
    }

    /// An invite's Share: the typed data, its hash and the fragments, wrapped for the saved
    /// co-signers and published as a CallSet's share is.
    func share(_ invite: Strk20RelayInviteReview) {
        run(.card(invite.id)) { model in
            let read = try await model.authority()
            let walletCore = model.core, id = invite.id
            return try await model.publish { now in
                try walletCore.shareMultisigStrk20Relay(id: id, read: read, now: now)
            }
        }
    }
}
