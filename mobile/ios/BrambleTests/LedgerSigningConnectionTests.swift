@testable import Bramble
import Foundation
import XCTest

/// A pending or refused Ledger connection before the signer can exchange an APDU.
@MainActor
final class LedgerSigningConnectionTests: XCTestCase {
    private let ledger = LedgerDevice(id: UUID(), name: "Nano X")

    func testPageGoneDuringTheConnectDropsItsLateResult() async throws {
        let scanner = FakeLedgerScanner(bluetooth: .ready, devices: [ledger])
        let script = try recordedLedgerExchanges(bundle: Bundle(for: Self.self))
        let late = ReplayLedgerDevice(script: script)
        var release: CheckedContinuation<Void, Never>?
        var gates = 0
        let osGate: LedgerOsCheck.Run = { device, _, _ in
            gates += 1
            return .success(device)
        }
        let signer = LedgerSigner(scanner: scanner, osGate: osGate, verified: LedgerOsVerified()) { _ in
            await withCheckedContinuation { release = $0 }
            return late
        }
        let exchange = Task { await signer.exchange(Data([0x5a, 0, 0, 0, 0]), for: nil) }
        try await until { signer.stage == .scanning }
        signer.choose(ledger)
        try await until { signer.stage == .connecting(ledger) }
        signer.finish()
        release?.resume()
        let answer = await exchange.value
        XCTAssertNil(answer, "a page that is gone is a cancel")
        XCTAssertEqual(gates, 0, "no OS check for a page that is gone")
        XCTAssertEqual(signer.stage, .idle, "the sheet stays closed")
        XCTAssertTrue(late.closed, "the late link is closed")
    }

    func testANewSignatureDoesNotReviveTheOldConnect() async throws {
        let scanner = FakeLedgerScanner(bluetooth: .ready, devices: [ledger])
        let script = try recordedLedgerExchanges(bundle: Bundle(for: Self.self))
        let late = ReplayLedgerDevice(script: script)
        var release: CheckedContinuation<Void, Never>?
        var connects = 0
        let signer = LedgerSigner(scanner: scanner, osGate: LedgerOsCheck.skipped, verified: LedgerOsVerified()) { _ in
            connects += 1
            if connects == 1 {
                await withCheckedContinuation { release = $0 }
                return late
            }
            return ReplayLedgerDevice(script: script)
        }
        let apdu = Data([0x5a, 0, 0, 0, 0])
        let old = Task { await signer.exchange(apdu, for: nil) }
        try await until { signer.stage == .scanning }
        signer.choose(ledger)
        try await until { signer.stage == .connecting(ledger) }
        signer.finish()
        let new = Task { await signer.exchange(apdu, for: nil) }
        try await until { signer.stage == .scanning }
        release?.resume()
        let answer = await old.value
        XCTAssertNil(answer, "the old signature stays ended once a new one starts")
        XCTAssertTrue(late.closed, "the old link is closed")
        XCTAssertEqual(signer.stage, .scanning, "the new signature's list is untouched")
        signer.choose(ledger)
        let reply = await new.value
        guard case .device? = reply else {
            XCTFail("expected the new signature to reach the device, got \(String(describing: reply))")
            return
        }
    }

    func testAGateRefusalOfTheSessionsLedgerIsShownNotTheList() async throws {
        let scanner = FakeLedgerScanner(bluetooth: .ready, devices: [ledger])
        let script = try recordedLedgerExchanges(bundle: Bundle(for: Self.self))
        let verified = LedgerOsVerified()
        var gates = 0
        let refusal = LedgerConnectModel.Refusal(reason: "rejected-on-device")
        let osGate: LedgerOsCheck.Run = { device, _, _ in
            gates += 1
            return gates == 1 ? .success(device) : .failure(refusal)
        }
        let signer = LedgerSigner(scanner: scanner, osGate: osGate, verified: verified) { _ in
            ReplayLedgerDevice(script: script)
        }
        let version = Data([0x5a, 0, 0, 0, 0])
        let first = Task { await signer.exchange(version, for: nil) }
        try await until { signer.stage == .scanning }
        signer.choose(ledger)
        _ = await first.value
        // The link dropped since: the session's Ledger is checked again, and the check refuses it.
        signer.finish()
        verified.ids = []
        let answer = await signer.exchange(version, for: nil)
        guard case .deviceFailure? = answer else {
            XCTFail("expected a device failure, got \(String(describing: answer))")
            return
        }
        XCTAssertEqual(scanner.scans, 1, "the refusal is shown, not a second list of Ledgers")
        let parked = Task { await signer.refused("wrong-device", for: nil) }
        try await until { if case .refused = signer.stage { true } else { false } }
        XCTAssertEqual(signer.stage, .refused(message: FriendlyError.message("rejected-on-device")))
        signer.cancel()
        let retried = await parked.value
        XCTAssertFalse(retried)
    }
}
