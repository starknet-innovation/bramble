@testable import Bramble
import BrambleCore
import XCTest

/// The create flow's choices against `multisig-deploy-view.ts`: every local account (Braavos and
/// Ledger included, family-labelled) and every keyed contact is a co-signer source, first source
/// of a key wins; the deployer list leaves Braavos out (wallet-core v0.12.0 refuses it); a saved
/// setup resumes at Approval; Fund's minimum rounds the fee up to the six decimals it prints; and
/// the funding list leaves Braavos out, starting on the active account.
final class MultisigSignerSourcesTests: XCTestCase {
    private func account(
        _ key: String,
        _ family: AccountFamily,
        ledger: Bool = false,
        name: String = "Account"
    ) -> AccountRecord {
        AccountRecord(
            id: "SN_SEPOLIA:0xa\(key.dropFirst(2))",
            network: .sepolia,
            family: family,
            classHash: "0x1",
            accountIndex: 0,
            address: "0xa\(key.dropFirst(2))",
            publicKey: key,
            deploymentSalt: nil,
            label: nil,
            displayName: name,
            shortAddress: "0xa…",
            typeLabel: nil,
            authorizationShape: "stark-pair",
            groupId: nil,
            active: false,
            hidden: false,
            imported: false,
            preFixReadyKey: false,
            ledger: ledger
        )
    }

    private func contact(_ key: String?, _ label: String) -> Contact {
        Contact(id: label, label: label, network: .sepolia, address: "0xc1", publicKeyX: key, nostrPublicKey: nil)
    }

    func testEveryLocalAccountAndKeyedContactIsASource() {
        let accounts = [
            account("0x11", .openZeppelin, name: "Main"),
            account("0x22", .braavos, name: "Brave"),
            account("0x33", .argent, ledger: true, name: "Device")
        ]
        let sources = MultisigSignerSources.participants(
            accounts: accounts,
            contacts: [contact("0x44", "Bob"), contact(nil, "No key"), contact("0x11", "Duplicate")],
            deploymentKeys: ["0x55", "0x44"]
        )
        XCTAssertEqual(sources.map(\.publicKeyX), ["0x11", "0x22", "0x33", "0x44", "0x55"])
        XCTAssertEqual(sources.map(\.source), [
            "Bramble account",
            "Braavos account",
            "Ready · Ledger account",
            "Saved contact",
            "Deployment setup"
        ])
        XCTAssertEqual(sources[0].label, "Main")
        XCTAssertEqual(sources[4].label, "Signer \(shortAddress("0x55"))")
    }

    func testBraavosCannotDeploy() {
        let accounts = [
            account("0x11", .openZeppelin),
            account("0x22", .braavos),
            account("0x33", .argent, ledger: true),
            account("0x44", .argent)
        ]
        let deployers = MultisigSignerSources.deployers(accounts: accounts, signerKeys: ["0x11", "0x22", "0x33"])
        XCTAssertEqual(deployers.map(\.publicKey), ["0x11", "0x33"])
    }

    func testASavedSetupResumesAtApproval() throws {
        let prediction = try argentMultisigPredict(
            config: ArgentMultisigConfig(threshold: 1, signerPublicKeys: ["0x11"]),
            salt: "0x0"
        )
        let saved = MultisigRecord(
            id: "setup",
            network: .sepolia,
            address: prediction.address,
            name: nil,
            threshold: nil,
            signerCount: 0,
            signerPublicKeys: [],
            hasCurrentConfig: false,
            deployment: prediction,
            localSignerAccountIds: []
        )
        let joined = MultisigRecord(
            id: "joined",
            network: .sepolia,
            address: prediction.address,
            name: nil,
            threshold: 1,
            signerCount: 1,
            signerPublicKeys: ["0x11"],
            hasCurrentConfig: true,
            deployment: nil,
            localSignerAccountIds: []
        )
        XCTAssertTrue(MultisigSignerSources.resumesAtApproval(saved))
        XCTAssertFalse(MultisigSignerSources.resumesAtApproval(joined))
        XCTAssertFalse(MultisigSignerSources.resumesAtApproval(nil))
    }

    func testFundingMinimumRoundsUpToTheShownPrecision() {
        let fee = FeeAmount(maxSpend: "123400000000001", unit: .fri, display: "0.000123 STRK")
        XCTAssertEqual(MultisigSignerSources.fundingMinimumText(fee), "0.000124 STRK")
        let exact = FeeAmount(maxSpend: "1000000000000000000", unit: .fri, display: "1 STRK")
        XCTAssertEqual(MultisigSignerSources.fundingMinimumText(exact), "1 STRK")
        XCTAssertFalse(MultisigSignerSources.funded(balance: "123400000000001", fee: fee))
        XCTAssertTrue(MultisigSignerSources.funded(balance: "124000000000000", fee: fee))
        XCTAssertFalse(MultisigSignerSources.funded(balance: nil, fee: fee))
        let wei = FeeAmount(maxSpend: "5", unit: .wei, display: "0.000000000000000005 ETH")
        XCTAssertEqual(MultisigSignerSources.fundingMinimumText(wei), wei.display)
        XCTAssertFalse(MultisigSignerSources.funded(balance: "100", fee: wei))
    }

    func testFundingLeavesBraavosOutAndPrefersTheActiveAccount() {
        let accounts = [
            account("0x11", .openZeppelin, name: "Main"),
            account("0x22", .braavos, name: "Brave"),
            account("0x33", .argent, ledger: true, name: "Device")
        ]
        let sources = MultisigFunding.fundingSources(accounts)
        XCTAssertEqual(sources.map(\.publicKey), ["0x11", "0x33"])
        XCTAssertEqual(MultisigFunding.fundingLabel(sources[1]), "Device · Ready · Ledger")
        XCTAssertEqual(MultisigFunding.defaultFundingSource(sources, active: sources[1].id), sources[1].id)
        XCTAssertEqual(MultisigFunding.defaultFundingSource(sources, active: accounts[1].id), sources[0].id)
        XCTAssertNil(MultisigFunding.defaultFundingSource([], active: nil))
        let fee = FeeAmount(maxSpend: "123400000000001", unit: .fri, display: "0.000123 STRK")
        XCTAssertEqual(MultisigSignerSources.fundingAmount(fee), "0.000124")
        XCTAssertNil(MultisigSignerSources.fundingAmount(FeeAmount(maxSpend: "5", unit: .wei, display: "5 wei")))
    }

    func testSignerCount() {
        XCTAssertEqual(MultisigSignerSources.signerCount(1), "1 signer")
        XCTAssertEqual(MultisigSignerSources.signerCount(3), "3 signers")
    }
}
