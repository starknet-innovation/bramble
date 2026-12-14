import BrambleCore
import Foundation

/// Milliseconds per second, for the wall-clock time observation periods are measured in.
private let millisecondsPerSecond: Double = 1_000

/// Send, deploy and local activity on top of `WalletStore`. Kept in its own file so the store
/// itself only gained the few stored properties these need.
extension WalletStore {
    /// A Send journey for the active account, or nil while locked. An undeployed Braavos account is
    /// refused by the core's review (`braavosDeployFirst`), which names the way out.
    /// `token` opens it on that asset (a token screen's Send); the recipient is still chosen first.
    func makeSendModel(token: String? = nil) -> SendFlowModel? {
        guard let account = activeRecord else { return nil }
        return SendFlowModel(
            core: core,
            network: networkInfo,
            account: account,
            accounts: visibleRecords,
            balances: balances,
            transport: sendTransport(accountId: account.id),
            trackedTokens: portfolio.preferences.trustedTokenAddresses(network: networkInfo.network),
            openingToken: token,
            pricing: (portfolio.prices, portfolio.currency),
            gasless: SendFlowModel.Gasless(
                driver: GaslessDriver(transport: portfolio.transport)
            ) { [weak self] addresses in await self?.portfolio.gaslessPrices(addresses) }
        ) { [weak self] plan in self?.plans.append(plan) }
    }

    /// "Fund from this wallet" (`openFunding`): makes `sourceId` the active account through the
    /// account switcher's `select`, then opens Send from it to the saved multisig `recipient` on the
    /// amount, with the funding minimum `amount` filled in. Send still estimates, reviews and asks
    /// to confirm, and the amount stays editable. Nil (the caller's "Open funding transfer failed")
    /// when the switch fails or does not land; the create flow on screen is left as it is.
    func makeFundingModel(sourceId: String, recipient: String, label: String, amount: String?) async -> SendFlowModel? {
        await select(id: sourceId)
        guard activeRecord?.id == sourceId, let model = makeSendModel() else { return nil }
        model.useRecipient(recipient, label: label)
        if let amount { model.amount = amount }
        model.completesDeployment = true
        return model
    }

    private func sendTransport(accountId: String) -> RpcTransport {
        #if DEBUG
        if let fixture = rpc.transport as? FixtureTransport,
           let simulated = FixtureSendTransport(base: fixture, core: core, accountId: accountId) {
            return simulated
        }
        #endif
        return rpc.transport
    }

    /// The standalone Deploy account flow for the active account (the core refuses a class it does
    /// not deploy, as the extension does). The core decides whether the sponsor may pay, from the
    /// last STRK read of this same account (nil when unread, which offers nothing).
    func makeDeployModel() -> DeployFlowModel? {
        guard let account = activeRecord else { return nil }
        let core = core
        let deployed: () async -> Bool = { [weak self] in
            guard let self, activeRecord?.id == account.id else { return false }
            await refreshSendState()
            return deployment == .deployed
        }
        let sponsorship = DeployFlowModel.Sponsorship(
            offer: { [weak self] plan in
                let strk = self?.portfolio.scope?.accountId == account.id ? self?.balances["STRK"] : nil
                let now = UInt64(Date().timeIntervalSince1970 * millisecondsPerSecond)
                return core.deploySponsorship(plan: plan, strkBalance: strk, nowUnixMs: now)
            },
            // The store's own HTTP path (BoundedHttp in the app), as gasless uses: a test's
            // fixture transport answers the sponsor too, so no test reaches the live gateway.
            http: portfolio.transport,
            deployed: deployed
        )
        return DeployFlowModel(
            core: core,
            network: networkInfo,
            account: account,
            transport: rpc.transport,
            track: { [weak self] plan in self?.plans.append(plan) },
            sponsorship: sponsorship
        )
    }

    /// The deployment of the saved multisig `multisigId`, signed by the local record `deployerId`
    /// and paid for from the multisig's own address; nil while locked or when that record is gone.
    /// The core refuses a deployer outside the reviewed signer set. Its plans are tracked like a send's.
    func makeMultisigDeployModel(multisigId: String, deployerId: String) -> DeployFlowModel? {
        guard let deployer = records.first(where: { $0.id == deployerId }) else { return nil }
        let core = core
        return DeployFlowModel(
            core: core,
            network: networkInfo,
            account: deployer,
            transport: rpc.transport,
            track: { [weak self] plan in self?.plans.append(plan) },
            prepare: { try core.prepareMultisigDeployment(multisigId: multisigId, deployerAccountId: deployerId) }
        )
    }

    /// Refreshes the deployment reading and the activity list, then settles recorded transactions
    /// through `observeActivity`. This is how a send whose reply was lost to backgrounding gets
    /// its outcome.
    func refreshSendState() async {
        guard let account = activeRecord else { return }
        let network = networkInfo
        deployment = await rpc.deploymentState(of: account.address, on: network)
        await refreshSignability(of: account, on: network)
        await observeActivity()
    }

    /// One observation pass over the active account's records, as the extension's
    /// `tx-observation.ts`: only records the core says are still observed are read (unresolved
    /// ones for an hour, accepted ones awaiting L1 for seven days), each at most once per its
    /// tier's period, through the core's status reconciliation (never signs; three not-found
    /// answers mark a record rejected). Then the core retires records that outlived their hour
    /// and hands out the notices owed, each shown once as an error toast, as the side panel does.
    /// Beside them, the slow pass's fee backfill (`activityFeeBackfill`, audit A13): settled rows
    /// still missing their receipt fee are refreshed the same way, at most once per slow period
    /// (their `activityObservationPeriodFor`), so a failed read is retried on a later pass.
    func observeActivity() async {
        guard let account = activeRecord else { return }
        let network = networkInfo
        portfolio.reloadActivity()
        let now = UInt64(Date().timeIntervalSince1970 * millisecondsPerSecond)
        let backfill = Set((try? core.activityFeeBackfill(accountId: account.id, nowMs: now)) ?? [])
        let log = (try? core.activity(accountId: account.id)) ?? []
        for record in log
            where activityNeedsObservation(record: record, nowMs: now) || backfill.contains(record.hash) {
            let period = activityObservationPeriodFor(record: record)
            if let last = observedAtMs[record.hash], now &- last < period { continue }
            observedAtMs[record.hash] = now
            guard let plan = try? core.refreshActivity(accountId: account.id, hash: record.hash) else { continue }
            _ = try? await SendDriver(plan: plan, network: network, transport: rpc.transport).run(from: .start)
        }
        portfolio.reloadActivity()
        let settled = UInt64(Date().timeIntervalSince1970 * millisecondsPerSecond)
        let notices = (try? core.takeActivityNotices(accountId: account.id, nowMs: settled)) ?? []
        // The host shows one toast at a time: with several owed notices the latest shows, and
        // every record keeps its status in Activity either way.
        if let notice = notices.last { toast = notice }
    }

    /// Runs `observeActivity` every `activityObservationPeriodMs()` (the fast period, the
    /// shortest any record is read at) while the wallet is open: the foreground stand-in for the
    /// extension's two observation alarms. Replaces any running ticker; `lock()` cancels it.
    func startActivityObservation() {
        observationTicker?.cancel()
        let period = Int64(activityObservationPeriodMs())
        observationTicker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(period))
                guard !Task.isCancelled, let self else { return }
                if route == .wallet { await observeActivity() }
            }
        }
    }
}
