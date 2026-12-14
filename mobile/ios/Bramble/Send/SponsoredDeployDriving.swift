import BrambleCore
import Foundation

/// The host loop of a sponsored deployment (`deploySponsorship`, mobile/docs/gasless.md), twin of
/// Android's `SponsoredDeploy.kt`. The core decides every step; this only moves its reads over the
/// plan's bound endpoint and the sponsor's requests over `BoundedHttp`, each sent once.
enum SponsoredDeployDriving {
    /// The one place the sponsor's requests may go (wallet-core's hard-coded relay URLs).
    static let route = "https://wallet.nodes.starknet.org/api/sponsored-deploy/"
    /// Milliseconds per second, for the wall clock `Confirm` carries.
    private static let millisecondsPerSecond: Double = 1_000

    /// HTTPS under the sponsor's route, with no credentials, query or `..` (the proof driver's rules).
    static func allowed(_ url: String) -> Bool {
        URL(string: url).map { Strk20ProofDriver.allowed($0, gateway: route) } ?? false
    }

    /// Confirms an available offer and runs it to the core's answer. Callers must not cancel it
    /// meanwhile: once confirmed the relay may broadcast.
    static func confirm(
        _ offer: any SponsoredDeploymentProtocol,
        over driver: SendDriver,
        http: any PortfolioTransport
    ) async -> SponsoredDeployStep {
        let now = UInt64(Date().timeIntervalSince1970 * millisecondsPerSecond)
        return await drive(offer, from: .confirm(nowUnixMs: now), over: driver, http: http)
    }

    /// Answers `offer`'s reads (over the plan's bound endpoint) and the sponsor's requests from
    /// `reply` until it offers, submits or ends. A read that fails is answered with an empty body
    /// and a request off the sponsor's route is answered as a failed exchange (nothing sent), so
    /// the core decides either way. Never cancels `offer`.
    static func drive(
        _ offer: any SponsoredDeploymentProtocol,
        from reply: SponsoredDeployReply,
        over driver: SendDriver,
        http: any PortfolioTransport
    ) async -> SponsoredDeployStep {
        var step = offer.advance(reply: reply)
        while true {
            switch step {
            case let .rpc(id, body):
                step = await offer.advance(reply: .rpc(id: id, body: driver.read(id: id, body: body)))

            case let .http(request):
                let outcome = allowed(request.url) ? await http.perform(request) : .unanswered
                step = offer.advance(reply: .http(outcome: outcome))

            default:
                return step
            }
        }
    }
}
