import BrambleCore
import Foundation

/// The open page's side of `accountsChanged` (wallet-core `docs/dapp-host.md`): the account list
/// that page was last given, and the diff against a fresh `read`, as the extension's
/// `pageEventsFor` decides it. `DappRequestSink` owns the one instance and records what each
/// account reply gave; a new page starts with nothing given.
@MainActor
final class DappPageAccounts {
    private struct NotAccounts: Error {}

    /// The methods whose result gives the page its account list.
    static let methods: Set<String> = ["wallet_requestAccounts", "mc_requestAccounts", "mc_accounts"]
    /// The re-read the host sends after a wallet change: it never queues a card.
    static let silentParams = #"{"silent_mode":true}"#

    /// The committed document's origin, nil before the first. A failed navigation leaves the
    /// document on screen, so only a commit changes it.
    private(set) var origin: String?
    /// Posts `accountsChanged` with a list to the page at an origin; the browser sets it.
    var emit: ((_ origin: String, _ accounts: [String]) -> Void)?
    /// The core's silent `wallet_requestAccounts` for an origin on the shown network: its result
    /// JSON, or nil when it did not answer with a result. The sink sets it.
    var read: (_ origin: String, _ shown: NetworkId) -> String? = { _, _ in nil }
    /// The list the page was last given; meaningful only once `given` is true.
    private var accounts: [String] = []
    private var given = false

    /// A new document committed at `origin`: it starts with nothing given, even on the same origin.
    func committed(_ origin: String?) {
        self.origin = origin
        accounts = []
        given = false
    }

    /// The page was answered `result` (the core's JSON) to one of `methods`.
    func gave(_ result: String) {
        guard let addresses = try? Self.addresses(result) else { return }
        accounts = addresses
        given = true
    }

    /// The one entry point after a wallet change that can change what a page sees (a revoke, the
    /// active account or network, a hidden account or multisig, lock and unlock): re-reads the open
    /// page's accounts without a card and emits `accountsChanged` when they differ from what the
    /// page was given. A page never given accounts is told only once it has some. `shown` is the
    /// network the wallet shows.
    func refresh(shown: NetworkId) {
        guard let origin, let result = read(origin, shown), let now = try? Self.addresses(result),
              given ? now != accounts : !now.isEmpty else { return }
        accounts = now
        given = true
        emit?(origin, now)
    }

    /// The addresses in an account method's result: `wallet_requestAccounts` answers a list of
    /// addresses, `mc_*` an object whose `accounts` each carry an `address`. Throws for anything else.
    nonisolated static func addresses(_ result: String) throws -> [String] {
        let value = try JSONSerialization.jsonObject(with: Data(result.utf8))
        if let list = value as? [String] { return list }
        guard let entries = (value as? [String: Any])?["accounts"] as? [[String: Any]] else { throw NotAccounts() }
        let addresses = entries.compactMap { $0["address"] as? String }
        guard addresses.count == entries.count else { throw NotAccounts() }
        return addresses
    }
}
