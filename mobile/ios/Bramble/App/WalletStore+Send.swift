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
    /// `source` sends from another of this network's records instead, with its own balances (read
    /// by the caller) behind the amount line and the core's fee check.
    func makeSendModel(
        token: String? = nil,
        source: (record: AccountRecord, balances: [String: String])? = nil
    ) -> SendFlowModel? {
        guard let account = source?.record ?? activeRecord else { return nil }
        return SendFlowModel(
            core: core,
            network: networkInfo,
            account: account,
            accounts: visibleRecords,
            balances: source?.balances ?? balances,
            transport: rpc.transport,
            trackedTokens: portfolio.preferences.trustedTokenAddresses(network: networkInfo.network),
            openingToken: token,
            pricing: (portfolio.prices, portfolio.currency),
            gasless: SendFlowModel.Gasless(
                driver: GaslessDriver(transport: portfolio.transport)
            ) { [weak self] addresses in await self?.portfolio.gaslessPrices(addresses) }
        ) { [weak self] plan in self?.plans.append(plan) }
    }

    /// "Fund from this wallet" (`bindDeploymentFunding`): a Send journey from `sourceId` to the
    /// saved multisig `recipient`, opened on the amount with the funding minimum `amount` filled in.
    /// Send still estimates, reviews and asks to confirm, and the amount stays editable. The source's
    /// own balances are read, so the active account is left as it is. Nil while locked, for a
    /// record not on this network, or when that read fails.
    func makeFundingModel(sourceId: String, recipient: String, label: String, amount: String?) async -> SendFlowModel? {
        guard let source = records.first(where: { $0.id == sourceId }),
              let funds = try? await rpc.balances(of: source.address, on: networkInfo),
              let model = makeSendModel(source: (source, funds)) else { return nil }
        model.useRecipient(recipient, label: label)
        if let amount { model.amount = amount }
        model.completesDeployment = true
        return model
    }

    /// The standalone Deploy account flow for the active account (the core refuses a class it does
    /// not deploy, as the extension does).
    func makeDeployModel() -> DeployFlowModel? {
        guard let account = activeRecord else { return nil }
        return DeployFlowModel(
            core: core,
            network: networkInfo,
            account: account,
            transport: rpc.transport
        ) { [weak self] plan in
            self?.plans.append(plan)
        }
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
        await observeActivity()
    }

    /// One observation pass over the active account's records, as the extension's
    /// `tx-observation.ts`: only records the core says are still observed are read (unresolved
    /// ones for an hour, accepted ones awaiting L1 for seven days), each at most once per its
    /// tier's period, through the core's status reconciliation (never signs; three not-found
    /// answers mark a record rejected). Then the core retires records that outlived their hour
    /// and hands out the notices owed, each shown once as an error toast, as the side panel does.
    func observeActivity() async {
        guard let account = activeRecord else { return }
        let network = networkInfo
        portfolio.reloadActivity()
        let now = UInt64(Date().timeIntervalSince1970 * millisecondsPerSecond)
        for record in activity where activityNeedsObservation(record: record, nowMs: now) {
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
