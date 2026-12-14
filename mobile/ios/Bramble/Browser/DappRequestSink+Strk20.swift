import BrambleCore

extension DappRequestSink {
    /// The STRK20 flow over `session`: proofs, reads and relays through a `Strk20ProofDriver` on
    /// one node of the card's network, the privacy service this launch uses (`PrivacyTransports`)
    /// unless a test passes `privacy`.
    static func strk20Flow(
        _ session: DappSession,
        core: WalletCore,
        rpc: RpcTransport,
        privacy: PrivacyTransport?,
        now: @escaping () -> Double
    ) -> DappStrk20Flow {
        let transports = PrivacyTransports.launch(rpc: rpc)
        return DappStrk20Flow(
            calls: DappStrk20Flow.Calls(
                approve: { session.approveStrk20(approvalId: $0, nowMs: $1) },
                advance: { session.advanceStrk20(approvalId: $0, reply: $1) },
                cancel: { session.cancelStrk20(approvalId: $0) }
            ),
            now: now
        ) { network in
            Strk20ProofDriver(
                endpoint: RpcEndpoint(network: endpointNetwork(network, wallet: core), transport: transports.rpc),
                network: network,
                privacy: privacy ?? transports.privacy
            )
        }
    }

    /// The close-only notice `card` shows instead of its STRK20 review, or nil.
    func strk20Notice(_ card: Card) -> Strk20Notice? {
        DappStrk20Cards.notice(card.kind, origin: card.origin) {
            // An account with no private route has no records; the core refuses whatever this misses.
            let accounts = (try? core.allAccountRecords()) ?? []
            return Dictionary(uniqueKeysWithValues: accounts.map { account in
                (account.id, (try? core.strk20ShadowScopes(accountId: account.id)) ?? [])
            })
        }
    }
}
