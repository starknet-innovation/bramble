import BrambleCore
import Foundation

/// Which accounts a Ledger flow reads (`onboard-session.ts`): Add account's "Ledger account" reads
/// Bramble's scheme, "Ready or Braavos Ledger account" reads Ready's, and first-run setup reads both.
enum LedgerRoute: Equatable {
    case bramble, ready, firstRun

    var schemes: [LedgerScheme] {
        switch self {
        case .bramble:
            [.bramble]

        case .ready:
            [.ready]

        case .firstRun:
            [.bramble, .ready]
        }
    }

    /// The families a key read at `scheme` is placed as. Ready and Braavos share a scheme.
    static func families(_ scheme: LedgerScheme) -> [AccountFamily] {
        scheme == .bramble ? [.openZeppelin, .argent] : [.argent, .braavos]
    }
}

/// One half of an address's on-chain state: what the read found, or `.unknown` when it failed.
enum LedgerFact: Equatable, Sendable {
    case present, absent, unknown
}

/// An address's on-chain state (`readLedgerAccountState`): deployed, and holding a known token.
struct LedgerActivity: Equatable, Sendable {
    var deployed: LedgerFact
    var funded: LedgerFact

    static let unknown = Self(deployed: .unknown, funded: .unknown)

    /// `ledgerCandidateActive`: deployed, or holding a known token. Unknown counts as inactive.
    var active: Bool {
        deployed == .present || funded == .present
    }
}

/// One account the picker lists: what the device key places, and its on-chain state once read.
struct LedgerRow: Equatable, Identifiable {
    let candidate: LedgerCandidate
    /// Nil while the on-chain check runs.
    var activity: LedgerActivity?
    /// Already in this wallet: listed, never selectable.
    var existing: Bool

    var id: String { candidate.address }
    var family: AccountFamily { candidate.request.family }
    var active: Bool { activity?.active == true }
    private var atBramblePath: Bool { family == .argent && candidate.request.scheme == .bramble }

    /// `ledgerCandidateSelectable`: never a held account; Argent and Braavos require activity
    /// because Bramble only creates OpenZeppelin accounts.
    var selectable: Bool {
        !existing && (family == .openZeppelin || active)
    }

    /// The row title; an Argent account at Bramble's path is named so beside Ready's.
    func title(namingPath: Bool) -> String {
        let index = candidate.request.accountIndex
        return namingPath && atBramblePath ? "Account \(index) · Bramble path" : "Account \(index)"
    }

    /// A check that ran and could not read the account (`ledger.candidate.balanceUnknown`).
    static let unchecked = "Couldn't check this account's activity. Try again."

    /// `candidateState`: the row's status, in the recovery picker's words.
    var status: String {
        if existing { return "Already in this wallet" }
        guard let activity else { return "Checking…" }
        if activity.deployed == .present { return "Deployed on Starknet" }
        switch activity.funded {
        case .present:
            return family == .openZeppelin ? "Funded and ready to deploy" : "Funded, not deployed"

        case .unknown:
            return Self.unchecked

        case .absent:
            break
        }
        // The check ran but could not read the deployment: never "Checking…" forever.
        if activity.deployed == .unknown { return Self.unchecked }
        if family == .braavos {
            return "No on-chain activity found — Bramble only imports existing Braavos accounts"
        }
        if family == .argent {
            return candidate.request.scheme == .ready
                ? "No on-chain activity found — Bramble only imports existing Ready accounts"
                : "No on-chain activity found — Bramble only imports existing Argent accounts"
        }
        return "No on-chain activity found"
    }
}

/// One family group of the Ledger picker.
struct LedgerGroup: Equatable {
    let title: String
    let rows: [LedgerRow]
    /// Whether rows name their path ("Account 3 · Bramble path").
    let namingPath: Bool

    var detected: Int { rows.filter(\.active).count }

    /// The groups `rows` form, in family order. When
    /// one group holds both paths' Argent accounts, an unused one at Bramble's path is left out,
    /// unless its balance read failed, so the failure is said, not hidden.
    static func groups(_ rows: [LedgerRow]) -> [Self] {
        [AccountFamily.openZeppelin, .argent, .braavos].compactMap { family in
            let members = rows.filter { $0.family == family }
            guard !members.isEmpty else { return nil }
            let atBramble = { (row: LedgerRow) in
                row.family == .argent && row.candidate.request.scheme == .bramble
            }
            let mixed = members.contains { !atBramble($0) } && members.contains(where: atBramble)
            let shown = mixed
                ? members.filter { row in
                    !atBramble(row) || row.active || row.activity == LedgerActivity(deployed: .absent, funded: .unknown)
                }
                : members
            let sorted = shown.enumerated()
                .sorted { lhs, rhs in
                    (lhs.element.candidate.request.accountIndex, lhs.offset)
                        < (rhs.element.candidate.request.accountIndex, rhs.offset)
                }
                .map(\.element)
            let ready = family == .argent && members.contains { !atBramble($0) }
            let name: String
            switch family {
            case .openZeppelin:
                name = "Bramble"

            case .argent:
                name = ready ? "Ready" : "Argent"

            case .braavos:
                name = "Braavos"

            default:
                return nil
            }
            return Self(title: "\(name) accounts", rows: sorted, namingPath: mixed)
        }
    }
}
