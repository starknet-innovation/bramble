import BrambleCore
import Foundation

/// Home's read-only flag and the second-factor recovery it offers (audit A14), on top of
/// `WalletStore`. The verdict is advisory, as the extension's: it greys Send and Swap and shows
/// the flag; the send plan keeps its own fail-closed checks.
extension WalletStore {
    /// The verdict for the active account; nil while unknown or read for another account.
    var activeSignability: Signability? {
        guard let signability, signability.accountId == activeRecord?.id else { return nil }
        return signability.verdict
    }

    /// Send and Swap are greyed while the active account is read-only.
    var readOnly: Bool { activeSignability?.readOnly == true }

    /// Shield too, except for an undeployed Braavos account, which can still reach its deploy step.
    var shieldReadOnly: Bool { readOnly && activeSignability?.reason != .undeployed }

    /// Re-reads the verdict for `account` (`ChainReads.signability`). A failed read clears the flag;
    /// one that lands after a lock, or on another account or network, is dropped.
    func refreshSignability(of account: AccountRecord, on network: NetworkInfo) async {
        let generation = lockGeneration
        let verdict = await ChainReads.signability(core: core, accountId: account.id, on: network, via: rpc.transport)
        guard lockGeneration == generation, activeRecord?.id == account.id,
              networkInfo.chainId == network.chainId else { return }
        signability = verdict.map { (account.id, $0) }
    }

    /// The flag's recovery action for the active account, at the step the latest verdict names;
    /// nil when the flag offers none (a Ledger account, or no recoverable restriction). Its plans
    /// are tracked like a send's, so a lock closes them.
    func makeRecoveryModel() -> RecoveryFlowModel? {
        guard let account = activeRecord,
              let step = RecoveryNotice.step(verdict: activeSignability, ledger: account.ledger) else { return nil }
        return RecoveryFlowModel(
            core: core,
            network: networkInfo,
            account: account,
            step: step,
            transport: rpc.transport
        ) { [weak self] plan in
            self?.plans.append(plan)
        }
    }
}
