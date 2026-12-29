import BrambleCore
import Foundation
import UIKit

/// Private balances on top of `WalletStore`. Every decision is the core's (`shieldTile`,
/// `privateLine`, `receivePoolNotice`, `unifiedHomeBalances`, …): this file only gathers the public
/// facts the store already has and hands them over. See mobile/docs/privacy.md §2.
extension WalletStore {
    /// Whether the account holds STRK for fees (the core's `strkAvailableForFees`).
    enum StrkFunding {
        case funded
        case unfunded
    }

    /// `nil` until the public balances have loaded; the core takes it as `strkFunded: Bool?`.
    var strkFunding: StrkFunding? {
        guard !balances.isEmpty, let raw = balances["STRK"] else { return nil }
        return raw.trimmingCharacters(in: CharacterSet(charactersIn: "0")).isEmpty ? .unfunded : .funded
    }

    /// Re-reads the selected account's private balances; a result for an older scope is dropped.
    func refreshPrivacy(quiet: Bool = false) async {
        guard let account = activeRecord else {
            privacy.reset()
            portfolio.setPrivacy(reading: privacy.reading, state: privacy.state)
            return
        }
        let finished = await privacy.refresh(
            core: core,
            network: networkInfo,
            accountId: account.id,
            preferences: portfolio.preferences,
            rpc: rpc.transport,
            quiet: quiet
        )
        // A finished read may have tracked a privately held curated token: save it.
        if finished { portfolio.persist() }
        // Private balances feed the portfolio's Home model (`unifiedHomeBalances`): rows and hero.
        portfolio.setPrivacy(reading: privacy.reading, state: privacy.state)
    }

    /// The extension's settle and pending-registration polls (`privacy-settle-poll.ts`,
    /// `privacy-pending-poll.ts`) as one: the privacy indexer lags the chain, so after an accepted
    /// write the private balances are re-read on `PrivacySettle.due` (0.5 s, 1.5 s, then 3 s after
    /// each read, for two minutes), quietly (a failed read leaves the last reading), only while the
    /// app is active and the account unchanged. `settled` ends it early (an activation once the read
    /// says registered). A new call replaces the running one; a lock or an account or network
    /// change resets `privacy`, which cancels it.
    func settlePrivacy(until settled: ((WalletStore) -> Bool)? = nil) {
        privacy.settle?.cancel()
        guard let accountId = activeRecord?.id else { return }
        let start = ContinuousClock.now
        privacy.settle = Task { [weak self] in
            var index = 0
            while let due = PrivacySettle.due(index, start: start, now: .now) {
                try? await Task.sleep(until: due, clock: .continuous)
                index += 1
                guard !Task.isCancelled, let self, activeRecord?.id == accountId else { return }
                guard UIApplication.shared.applicationState == .active else { continue }
                await refreshPrivacy(quiet: true)
                if settled?(self) == true { return }
            }
        }
    }

    /// A private write of `accountId` was accepted: the settle poll, a re-read and, with `balances`,
    /// the public balances, only while it is still the active account. A write that lands after
    /// an account switch (a confirmed spend outlives its screen) leaves the new account alone.
    func privateWriteLanded(
        _ accountId: String,
        balances: Bool = true,
        until settled: ((WalletStore) -> Bool)? = nil
    ) async {
        guard activeRecord?.id == accountId else { return }
        // Start the poll first: a screen that leaves cancels this callback at its next await.
        settlePrivacy(until: settled)
        await refreshPrivacy()
        if balances { await refreshBalances() }
    }

    /// Whether the last read says this account is registered (ends an activation's settle).
    var privacyRegistered: Bool { privacy.reading == .settled(registration: .registered) }

    /// "Unlock anyway": clears the active account's paused private write (the core's maturity
    /// journal) and says whether there was one. Call only after the person read the risk; throws
    /// the core's refusal (a live proof or send, a lock, a Ledger account).
    func unlockPendingPrivateWrite() throws -> Bool {
        guard let account = activeRecord else { throw Strk20ProofError.Privacy(error: .Locked) }
        return try core.unlockStrk20PendingWrite(accountId: account.id)
    }

    /// Activation for the active account, over this launch's privacy and RPC transports (the
    /// offline fixture in a DEBUG fixture launch). Its plan is tracked, so a lock closes it; an
    /// accepted registration re-reads the private balances.
    func makeActivation() -> Strk20Activation? {
        guard let account = activeRecord else { return nil }
        return Strk20Activation(
            core: core,
            network: networkInfo,
            account: account,
            transports: PrivacyTransports.launch(rpc: rpc.transport),
            reading: privacy.state,
            track: { [weak self] plan in self?.plans.append(plan) },
            registered: { [weak self] in
                await self?.privateWriteLanded(account.id, balances: false) { $0.privacyRegistered }
            }
        )
    }

    /// A self-paid shield of `tokenAddress` (STRK when nil) for the active account; nil while
    /// locked or for a token this network does not bundle. Its plan is tracked for lock.
    func makeShield(tokenAddress: String?) -> Strk20Shield? {
        let info = networkInfo
        guard let account = activeRecord,
              let token = info.tokens.first(where: { token in
                  tokenAddress.map { $0.lowercased() == token.address.lowercased() } ?? (token.symbol == "STRK")
              })
        else { return nil }
        return Strk20Shield(
            core: core,
            network: info,
            account: account,
            token: token,
            transports: PrivacyTransports.launch(rpc: rpc.transport),
            track: { [weak self] plan in self?.shieldPlans.append(plan) },
            shielded: { [weak self] in await self?.privateWriteLanded(account.id) }
        )
    }

    /// A private spend of `tokenAddress` for the active account, opening as an unshield to its
    /// own public balance; nil while locked or for a token this network does not bundle. The core
    /// refuses a session from an earlier unlock, so a lock needs no tracking here.
    func makeSpend(tokenAddress: String) -> Strk20Spend? {
        let info = networkInfo
        guard let account = activeRecord,
              let token = info.tokens.first(where: { $0.address.lowercased() == tokenAddress.lowercased() })
        else { return nil }
        let core = core
        return Strk20Spend(
            network: info,
            accountAddress: account.address,
            token: token,
            destination: .publicBalance,
            transports: PrivacyTransports.launch(rpc: rpc.transport),
            prepare: { amount, recipient, destination in
                destination == .publicBalance
                    ? try core.prepareStrk20Unshield(
                        accountId: account.id, tokenAddress: token.address, amount: amount, recipient: recipient
                    )
                    : try core.prepareStrk20PrivateSend(
                        accountId: account.id, tokenAddress: token.address, amount: amount, recipient: recipient
                    )
            },
            spent: { [weak self] in await self?.privateWriteLanded(account.id) }
        )
    }

    var shieldTileState: ShieldTile {
        shieldTile(
            network: network,
            deployment: deployment,
            strkFunded: strkFunding.map { $0 == .funded },
            reading: privacy.reading
        )
    }

    var poolNotice: PoolNotice {
        receivePoolNotice(
            deployment: deployment,
            strkFunded: strkFunding.map { $0 == .funded },
            reading: privacy.reading
        )
    }

    var privacyHeaderStatus: PrivacyStatus { privacyStatus(network: network, reading: privacy.reading) }

    /// Home's private-balances row under the token list: the retry, the no-pool answer, or none.
    var privacyHomeRow: HomePrivateRow { homePrivateRow(network: network, reading: privacy.reading) }

    func tokenDetailPrivacyFor(_ token: String) -> TokenDetailPrivacy {
        tokenDetailPrivacy(
            network: network,
            deployment: deployment,
            reading: privacy.reading,
            tokenAddress: token,
            state: privacy.state
        )
    }

    var includesShieldedBalances: Bool {
        shieldedBalancesIncluded(
            reading: privacy.reading,
            state: privacy.state,
            hiddenTokenAddresses: portfolio.hiddenTokenAddresses
        )
    }
}
