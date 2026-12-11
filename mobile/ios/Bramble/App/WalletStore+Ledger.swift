import BrambleCore

/// Ledger accounts into the vault (P8): a Ledger-only wallet at onboarding, or more Ledger accounts
/// beside the wallet's own. The core places every address from the request the picker read; this
/// layer only orders the calls and refreshes. The picker offers OpenZeppelin and Argent, which
/// pass no activity proof to the core.
extension WalletStore {
    /// Creates a wallet with no recovery phrase from the first picked account, sealed under
    /// `password`, then adds the rest; the first stays active. Throws `LedgerWalletError` for no
    /// picks, and the core's refusal when the wallet was not created. Once it exists the wallet
    /// counts as created: a later pick that fails to add is shown as an error toast, never thrown,
    /// so onboarding moves on and a retry never meets "a wallet already exists".
    func createLedgerWallet(password: String, requests: [LedgerAccountRequest]) async throws {
        guard let first = requests.first else { throw LedgerWalletError.noAccounts }
        let activity = try await ledgerActivityReplies(for: requests)
        let core = core
        let failed: Int
        do {
            failed = try await work {
                let record = try core.createLedgerWallet(password: password, request: first, activity: activity[0])
                let refused = zip(requests.dropFirst(), activity.dropFirst()).filter { request, replies in
                    (try? core.addLedgerAccount(request: request, activity: replies)) == nil
                }.count
                if requests.count > 1 { try? core.selectAccount(accountId: record.id) }
                return refused
            }
        } catch {
            routeToUnlockIfLockedDuringCreation(error)
            throw error
        }
        if failed > 0 { toast = Self.ledgerNotAdded(failed) }
    }

    /// The toast after onboarding for `count` picks the core refused to add.
    static func ledgerNotAdded(_ count: Int) -> String {
        count == 1 ? "1 account wasn't added. Add it from Add account."
            : "\(count) accounts weren't added. Add them from Add account."
    }

    /// Adds the picked Ledger accounts to the unlocked wallet; the last one added is active, as
    /// each add makes its account active.
    func addLedgerAccounts(_ requests: [LedgerAccountRequest]) async throws {
        let activity = try await ledgerActivityReplies(for: requests)
        let core = core
        // Reload the wallet even if a later pick fails.
        let outcome = try await work {
            Result {
                for (request, replies) in zip(requests, activity) {
                    _ = try core.addLedgerAccount(request: request, activity: replies)
                }
            }
        }
        scheduleIdleLock()
        let previous = activeRecord?.id
        await reloadAccounts()
        if activeRecord?.id != previous { await refreshBalances(reset: true) }
        try outcome.get()
        notify(requests.count == 1 ? "Account added" : "\(requests.count) accounts added")
    }

    /// Recheck picked Braavos accounts at the vault boundary. Each account's replies stay in
    /// its own batch. A failed read gives the core no evidence, so it refuses the import.
    private func ledgerActivityReplies(for requests: [LedgerAccountRequest]) async throws -> [[RpcResponse]] {
        let generation = lockGeneration
        var activity: [[RpcResponse]] = []
        for request in requests {
            guard request.family == .braavos else {
                activity.append([])
                continue
            }
            let network = endpointNetwork(request.network, wallet: core)
            let reads = try ledgerAccountActivityRequests(request: request)
            let replies = try? await rpc.send(reads, on: network)
            try Task.checkCancellation()
            guard lockGeneration == generation else { throw CoreError.Locked }
            activity.append(replies ?? [])
        }
        return activity
    }

    /// Whether the unlocked wallet has a recovery phrase; a Ledger-only wallet has none and hides
    /// what needs one. True when the core cannot say, so nothing is hidden by a failed read.
    var hasRecoveryPhrase: Bool {
        (try? core.hasRecoveryPhrase()) ?? true
    }

    /// Whether "Find my other accounts" is offered: a wallet with a phrase that has finished
    /// first-run recovery. Unlike `hasRecoveryPhrase`, a failed read hides it.
    var canFindOwnAccounts: Bool {
        (try? core.hasRecoveryPhrase()) == true && (try? core.recoveryPending()) == false
    }

    /// Addresses on the selected network, so the picker shows which accounts are already here.
    var heldAddresses: Set<String> {
        Set(records.map(\.address))
    }
}

/// Why a Ledger wallet was not created before the core was asked.
enum LedgerWalletError: Error {
    /// No account was picked.
    case noAccounts
}
