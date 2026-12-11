/** Public account-recovery coordinates and bounded discovery results. */
import { hasOnlyKnownKeys, isRecord } from "@bramble/core/json";
import { canonicalFelt, isNonZeroStarkFieldElement, sameFelt } from "../networks/networks";
import {
  ARGENT_ACCOUNT_CLASS_HASH,
  BRAAVOS_DEPLOYMENT_CLASS_HASH,
  deploymentClasses,
  XVERSE_ARGENT_CLASS_HASH,
} from "./account-families";
import {
  type AccountContractType,
  isAccountContractType,
  isRecoverableAccountRef,
  type RecoverableAccountRef,
  recoveryLadderIndex,
} from "./accounts";
import { isPqMode, isPqScheme, PQ_MODE_HYBRID, type PqMode, type PqScheme } from "./post-quantum";

/** Shared recovery bounds consumed by input validation, scanning, and UI. */
export const RECOVERY_SCAN_LIMITS = {
  batchSize: 4,
  defaultCount: 20,
  maxIndex: 0x7fffffff,
  // Fail-safe ceiling on how many indices one scan may cover, so an endpoint
  // that answers "deployed" to every probe cannot extend the scan forever.
  maxScannedIndexes: 200,
  maxSelections: 40,
} as const;

/**
 * The hardened account index Bramble Companion reserves for its agent accounts: `"AGNT"`
 * in ASCII (#336). Bramble Companion derives from the same phrase on the same
 * `accountIndex` axis, and keeps accounts that AI agents may drive under a
 * permission grant on this branch so they never appear in a mainstream
 * wallet. Bramble never derives, scans, restores, or creates an account here.
 */
export const RESERVED_AGENT_ACCOUNT_INDEX = 0x41474e54;

/**
 * One HD coordinate selected for restoration into the encrypted vault.
 *
 * `classHash` names the release the candidate was derived at. It is part of the
 * coordinate, not a detail of it: the same key and index land at a different
 * address under each Argent release or Braavos class, so a selection without it
 * is re-derived somewhere else and restores an account the user never picked.
 * Absent means the family's own default — the release this wallet creates for
 * Argent, the per-network class for OpenZeppelin. Braavos has no default, since
 * this wallet never creates one, so a Braavos selection must name its class.
 *
 * `address` is set only for an account found by its address (issue 398): one
 * whose address no derivation reproduces (a guardian, another salt, a rotated
 * key), matched instead by its on-chain owner key. The coordinate still says
 * which key signs; the record keeps this address. The background re-reads the
 * owner and refuses the restore unless that key still controls it.
 *
 * `pqUpgraded` marks an own OpenZeppelin account that was upgraded in place
 * to quantum protection (issue 1140): same address, the signer the chain
 * reports. The background sets it from the chain before the write, whatever
 * the request said, and the vault re-derives the key, so the account is never
 * restored to sign Stark-only.
 */
export type RecoveryAccountSelection = {
  readonly accountContractType: AccountContractType;
  readonly accountIndex: number;
  readonly address?: string;
  readonly classHash?: string;
  readonly derivation?: RecoveryDerivationKind;
  readonly pq?: RecoveryPqCoordinate;
  readonly pqUpgraded?: RecoveryPqUpgrade;
};

/** The signer an own account upgraded in place holds on chain (issue 1140). */
export type RecoveryPqUpgrade = { readonly mode: PqMode; readonly scheme: PqScheme };

/** Exact validator for a {@link RecoveryPqUpgrade} from an untrusted message. */
export const isRecoveryPqUpgrade = (value: unknown): value is RecoveryPqUpgrade =>
  isRecord(value) &&
  hasOnlyKnownKeys(value, ["mode", "scheme"]) &&
  isPqScheme(value["scheme"]) &&
  isPqMode(value["mode"]);

/**
 * A created protected account's post-quantum coordinate (issue 1140). Its
 * address commits to the key of `addressScheme`, the scheme it was created
 * with; `scheme` and `mode` are the signer the chain reports today (a key
 * rotation or a switch to post-quantum only keeps the address). An undeployed
 * account still has its creation signer: `addressScheme`, hybrid. Only this
 * wallet's own OpenZeppelin ladder creates one, so only that family carries it.
 */
export type RecoveryPqCoordinate = {
  readonly addressScheme: PqScheme;
  readonly legacySepolia?: true;
  readonly mode: PqMode;
  readonly scheme: PqScheme;
};

/** Exact validator for a {@link RecoveryPqCoordinate} from an untrusted message. */
export const isRecoveryPqCoordinate = (value: unknown): value is RecoveryPqCoordinate =>
  isRecord(value) &&
  hasOnlyKnownKeys(value, ["addressScheme", "legacySepolia", "mode", "scheme"]) &&
  (value["legacySepolia"] === undefined || value["legacySepolia"] === true) &&
  isPqScheme(value["addressScheme"]) &&
  isPqScheme(value["scheme"]) &&
  isPqMode(value["mode"]);

/** The signer an undeployed created account has: its creation scheme, hybrid. */
export const isCreationPqCoordinate = (pq: RecoveryPqCoordinate): boolean =>
  pq.scheme === pq.addressScheme && pq.mode === PQ_MODE_HYBRID;

/**
 * Which key ladder a selection's index walks. Absent means the family's own
 * vendor scheme — Ready's ETH-seeded address axis for Argent (issue 505), the
 * BIP-44 address axis for Braavos, this wallet's hardened account axis for
 * OpenZeppelin — so only an Argent account created by this wallet on its own
 * ladder needs to spell `starknet-bip44` out.
 */
export type RecoveryDerivationKind = "argentx-bip44" | "starknet-bip44";

/**
 * Why a detected account can be watched but not signed for from this wallet
 * (issue 542): a guardian is a second approver the phrase cannot supply, a
 * changed owner means the phrase no longer holds the key, an unsupported owner
 * type signs in a way this wallet cannot produce, an unauthorizable live
 * release expects an encoding it does not emit, and a strong signer (Braavos
 * 2FA/3FA) demands a device approval beside the key.
 */
export type RecoverySigningRestriction =
  | "guardian"
  | "owner-changed"
  | "owner-type"
  | "release"
  | "strong-signer";

const SIGNING_RESTRICTIONS: readonly RecoverySigningRestriction[] = [
  "guardian",
  "owner-changed",
  "owner-type",
  "release",
  "strong-signer",
];

/**
 * One derived account and the chain evidence that made it discoverable.
 * `restriction` is the scan's advisory signability verdict for a deployed
 * Argent candidate; absent means none found or the probe did not answer — the
 * transaction path re-checks authoritatively either way. `byAddress` marks an
 * account found by its pasted address (issue 398): its address is the one the
 * chain reported, not the one its coordinate derives, so a pick of it must
 * carry that address. `privacyPool: "other-wallet"` is the scan's advisory
 * note that another wallet registered this deployed account with the privacy
 * pool, so private balances will be off for it here; absent means not
 * registered, registered under this wallet's key, or the pool did not answer.
 * It never blocks the import — the private-action path re-checks.
 */
export type RecoveryAccountCandidate = {
  readonly account: RecoverableAccountRef;
  readonly byAddress?: true;
  readonly deployed: boolean;
  readonly funded: boolean;
  readonly pq?: RecoveryPqCoordinate;
  readonly privacyPool?: "other-wallet";
  readonly restriction?: RecoverySigningRestriction;
};

/**
 * True for a valid hardened BIP-44 account index this wallet may use. The
 * Bramble Companion agent index ({@link RESERVED_AGENT_ACCOUNT_INDEX}) is refused, so a
 * manual index, a restore selection, or a creation request can never land on
 * it.
 */
export const isRecoveryAccountIndex = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= RECOVERY_SCAN_LIMITS.maxIndex &&
  value !== RESERVED_AGENT_ACCOUNT_INDEX;

// Whether a selection's class is one its family can be deployed with, given
// that OpenZeppelin carries none (resolved per network) and Braavos must name one.
const hasSelectableClass = (
  accountContractType: AccountContractType,
  classHash: unknown,
): boolean => {
  if (accountContractType === "openzeppelin") {
    return classHash === undefined;
  }
  if (classHash === undefined) {
    return accountContractType === "argent";
  }
  return (
    typeof classHash === "string" &&
    deploymentClasses(accountContractType).some((entry) => sameFelt(entry.classHash, classHash))
  );
};

/**
 * Validates one exact recovery coordinate at a runtime boundary. A class that no
 * account of the named family could have been deployed with is refused, as is a
 * Braavos selection that names no class at all.
 */
export const isRecoveryAccountSelection = (value: unknown): value is RecoveryAccountSelection =>
  isRecord(value) &&
  hasOnlyKnownKeys(value, [
    "accountContractType",
    "accountIndex",
    "address",
    "classHash",
    "derivation",
    "pq",
    "pqUpgraded",
  ]) &&
  isAccountContractType(value["accountContractType"]) &&
  isSelectableAddress(value["accountContractType"], value["address"]) &&
  isRecoveryAccountIndex(value["accountIndex"]) &&
  hasSelectableClass(value["accountContractType"], value["classHash"]) &&
  hasSelectableDerivation(value["accountContractType"], value["derivation"]) &&
  hasSelectablePq(value);

// A post-quantum coordinate names this wallet's own OpenZeppelin ladder and
// nothing else: no vendor class, no address found by owner match. An upgrade
// marker is the plain account of that ladder, so it never rides with `pq`.
const hasSelectablePq = (value: Record<string, unknown>): boolean =>
  (value["pq"] === undefined ||
    (value["accountContractType"] === "openzeppelin" &&
      value["address"] === undefined &&
      isRecoveryPqCoordinate(value["pq"]))) &&
  (value["pqUpgraded"] === undefined ||
    (value["accountContractType"] === "openzeppelin" &&
      value["address"] === undefined &&
      value["pq"] === undefined &&
      isRecoveryPqUpgrade(value["pqUpgraded"])));

// An address found by owner match is canonical and names an Argent or Braavos
// account: the families whose owner key the import-by-address reader matches.
const isSelectableAddress = (accountContractType: AccountContractType, address: unknown): boolean =>
  address === undefined ||
  (accountContractType !== "openzeppelin" &&
    typeof address === "string" &&
    isNonZeroStarkFieldElement(address) &&
    canonicalFelt(address) === address);

// Only Argent accounts exist on two ladders (the vendor's and this wallet's
// own); every other family walks exactly one, so naming a scheme there is
// either redundant or wrong, and wrong fails closed.
const hasSelectableDerivation = (
  accountContractType: AccountContractType,
  derivation: unknown,
): boolean => {
  if (derivation === undefined) return true;
  if (derivation !== "argentx-bip44" && derivation !== "starknet-bip44") return false;
  return derivation === "starknet-bip44" || accountContractType === "argent";
};

/**
 * The identity of one recovery coordinate, used to reject duplicate selections.
 * Single-sourced so the side panel and the vault can never disagree about what
 * counts as "the same account" — including the class, canonicalized so a padded
 * and an unpadded spelling of one hash do not read as two coordinates.
 */
export const recoverySelectionKey = (selection: RecoveryAccountSelection): string =>
  [
    selection.accountContractType,
    selectionDerivation(selection),
    selectionClass(selection),
    selection.accountIndex,
    // An address found by owner match is its own account: the same coordinate
    // also derives a counterfactual address the scan may list beside it.
    ...(selection.address === undefined ? [] : [selection.address]),
    // A created protected account sits at its own address beside the plain
    // account of the same index, one per creation scheme.
    ...(selection.pq === undefined
      ? []
      : [`pq${selection.pq.addressScheme}${selection.pq.legacySepolia ? "-legacy" : ""}`]),
  ].join(":");

/**
 * The key ladder a selection restores on, with the family default applied
 * (issue 505): Argent means Ready's scheme unless the selection names this
 * wallet's own ladder. Single-sourced so the duplicate check, the scan, and
 * the vault derivation can never disagree about what an index means.
 */
export const selectionDerivation = (selection: RecoveryAccountSelection): RecoveryDerivationKind =>
  selection.derivation ??
  (selection.accountContractType === "argent" ? "argentx-bip44" : "starknet-bip44");

// An absent Argent class means the release this wallet creates, so it has to key
// the same as naming that release outright; otherwise one account, selected
// both ways, passes the duplicate check twice.
const selectionClass = (selection: RecoveryAccountSelection): string => {
  if (selection.classHash !== undefined) {
    return canonicalFelt(selection.classHash) ?? "";
  }
  return selection.accountContractType === "argent"
    ? (canonicalFelt(ARGENT_ACCOUNT_CLASS_HASH) ?? "")
    : "default";
};

/**
 * How many indices a scan must cover given what it has already found: at least
 * `defaultCount`, and always `defaultCount` past the highest index with
 * on-chain evidence (deployed or funded), so a ladder of real accounts keeps
 * the search going and a quiet tail of `defaultCount` indices ends it.
 * Candidates offered only as creatable defaults extend nothing. Bounded by
 * `maxScannedIndexes`; an empty list yields the floor, so there is no failure
 * path. Single-sourced here so the background's completion verdict and the
 * UI's progress denominator cannot disagree.
 */
export const recoveryScanTarget = (candidates: readonly RecoveryAccountCandidate[]): number => {
  const highestActive = candidates.reduce(
    (highest, candidate) =>
      candidate.deployed || candidate.funded
        ? Math.max(highest, recoveryLadderIndex(candidate.account))
        : highest,
    -1,
  );
  return Math.min(
    Math.max(
      RECOVERY_SCAN_LIMITS.defaultCount,
      highestActive + 1 + RECOVERY_SCAN_LIMITS.defaultCount,
    ),
    RECOVERY_SCAN_LIMITS.maxScannedIndexes,
  );
};

/** One derivation the recovery scan tries at every index. */
export type RecoveryScanShape = {
  readonly accountContractType: AccountContractType;
  readonly classHash?: string;
  readonly derivation?: RecoveryDerivationKind;
};

/**
 * The derivations the recovery scan tries at each index, in scan order: one per
 * class an account could have been deployed with, not one per family. A Ready
 * account deployed at Argent 0.3.x keeps that address forever, whatever it
 * upgraded to, so scanning only the release this wallet creates finds nobody
 * who arrived from Ready. The wallet's own OpenZeppelin class stays resolved
 * per network by Krusty rather than listed here.
 *
 * Argent walks two ladders, and every Argent release is scanned on both. The
 * Ready extension derives its keys on an ETH-seeded tree ("argentx-bip44",
 * issue 505). Other Argent-account apps, Ready mobile among them, derive
 * straight from the phrase on this wallet's own ladder, and their accounts
 * date from Argent 0.3.x too: one deployed at 0.3.1 and since upgraded was
 * missed because only the release this wallet creates was scanned there.
 * Xverse derives on that own ladder at its own Argent build (issue 734), so
 * that class is scanned there and never on Ready's. Braavos keys live on the
 * plain BIP-44 address axis, which the vault derivation maps to by family.
 * Pure; public coordinates only.
 */
export const recoveryScanShapes = (): readonly RecoveryScanShape[] => [
  { accountContractType: "openzeppelin" },
  ...deploymentClasses("argent").map((entry) => ({
    accountContractType: "argent" as const,
    classHash: entry.classHash,
  })),
  ...deploymentClasses("argent")
    .filter((entry) => !sameFelt(entry.classHash, XVERSE_ARGENT_CLASS_HASH))
    .map((entry) => ({
      accountContractType: "argent" as const,
      classHash: entry.classHash,
      derivation: "argentx-bip44" as const,
    })),
  ...deploymentClasses("braavos").map((entry) => ({
    accountContractType: "braavos" as const,
    classHash: entry.classHash,
  })),
];

/**
 * Whether this candidate is listed before it exists on chain: one row per
 * family at the class it creates today (its own OpenZeppelin account, Argent at
 * the release it deploys, Braavos at the current app's deployment class), so
 * every group shows its index-zero address. Only OpenZeppelin is selectable
 * unused; the picker shows the other two view-only, since an undeployed,
 * unfunded Ready or Braavos address belongs to nobody. Older releases and
 * classes are only ever found. Pure.
 */
export const isCreatableCandidate = (account: RecoverableAccountRef): boolean =>
  account.derivation.kind === "starknet-bip44" &&
  (account.accountContractType === "openzeppelin" ||
    (account.accountContractType === "argent" &&
      sameFelt(account.classHash, ARGENT_ACCOUNT_CLASS_HASH)) ||
    (account.accountContractType === "braavos" &&
      sameFelt(account.classHash, BRAAVOS_DEPLOYMENT_CLASS_HASH)));

/**
 * Whether the scan lists a candidate it derived at `accountIndex`: anything
 * with on-chain evidence (deployed or funded), and a creatable default
 * ({@link isCreatableCandidate}) only at index zero or when the user searched
 * that index by hand (`manual`). Everything else is dropped unseen. Pure.
 */
export const keepsRecoveryCandidate = (
  candidate: RecoveryAccountCandidate,
  accountIndex: number,
  manual: boolean,
): boolean =>
  candidate.deployed ||
  candidate.funded ||
  (isCreatableCandidate(candidate.account) && (accountIndex === 0 || manual));

/**
 * Why the active account cannot sign on the wallet's own surfaces (issue 54x):
 * one of the per-account signing restrictions; "braavos", a Braavos account
 * this wallet cannot authorize for at all; or "undeployed", a Braavos
 * counterfactual that must be deployed through its own reviewed step before
 * it can send anything.
 */
export type ReadOnlyReason = RecoverySigningRestriction | "braavos" | "undeployed";

/** Validates a read-only reason at runtime boundaries. */
export const isReadOnlyReason = (value: unknown): value is ReadOnlyReason =>
  value === "braavos" ||
  value === "undeployed" ||
  SIGNING_RESTRICTIONS.includes(value as RecoverySigningRestriction);

/** Validates one advisory signing restriction at runtime boundaries. */
export const isRecoverySigningRestriction = (value: unknown): value is RecoverySigningRestriction =>
  SIGNING_RESTRICTIONS.includes(value as RecoverySigningRestriction);

/** Validates one public discovery result before caching or rendering it. */
export const isRecoveryAccountCandidate = (value: unknown): value is RecoveryAccountCandidate =>
  isRecord(value) &&
  hasOnlyKnownKeys(value, [
    "account",
    "byAddress",
    "deployed",
    "funded",
    "pq",
    "privacyPool",
    "restriction",
  ]) &&
  isRecoverableAccountRef(value["account"]) &&
  (value["byAddress"] === undefined || value["byAddress"] === true) &&
  typeof value["deployed"] === "boolean" &&
  typeof value["funded"] === "boolean" &&
  (value["privacyPool"] === undefined || value["privacyPool"] === "other-wallet") &&
  (value["restriction"] === undefined || isRecoverySigningRestriction(value["restriction"])) &&
  (value["pq"] === undefined || isRecoveryPqCoordinate(value["pq"]));

/**
 * Why an account pasted by its address (issue 398) cannot be imported, one per
 * reason the user acts on differently. The background answers with these and
 * the panel translates each; single-sourced so the two cannot drift.
 */
export const ADDRESS_IMPORT_REFUSALS = {
  // Bramble's own OpenZeppelin account, which "Find my accounts" recovers.
  brambleAccount: "account is a bramble account",
  invalid: "invalid account address to import",
  noMatch: "recovery phrase does not control this account",
  nonStarkOwner: "account signer not supported for import",
  notDeployed: "no account at this address on this network",
  // The wallet's own vault or session changed between the check and the write.
  stale: "wallet changed during the account check",
  unavailable: "account lookup unavailable",
  // The two SNF-operated sources answered differently about the account.
  unconfirmed: "account lookup sources disagree",
  unsupportedClass: "account class not supported for import",
} as const;

/**
 * The Ready account a private key was proved to control at a pasted address
 * (issue 779): public data only — the id and address it is stored under, the
 * class its record keeps, and the scan's advisory restriction (a guardian
 * imports view only until it is recovered). Never carries key material.
 */
export type KeyAddressCandidate = {
  readonly accountId: string;
  readonly address: string;
  readonly byAddress: true;
  readonly classHash: string;
  readonly deployed: true;
  readonly restriction?: RecoverySigningRestriction;
};

/**
 * Raw diagnostic for a Ready key with no account behind it on this network
 * (issue 776). The background refuses with it; the panel offers the address
 * finder after it (issue 779), so the two read one string.
 */
export const NO_READY_ACCOUNT_FOR_KEY = "No Ready account found for this key";

/**
 * The private-key variant's own refusals (issue 779). Every other reason a
 * pasted address is refused is one of {@link ADDRESS_IMPORT_REFUSALS}; these
 * name the key rather than a phrase, point a Bramble account at the account
 * type that imports it, and say a Braavos account is not a key import.
 */
export const KEY_ADDRESS_IMPORT_REFUSALS = {
  brambleAccount: "account is a bramble account, not a ready account",
  braavosAccount: "account is a braavos account, not a ready account",
  noMatch: "private key does not control this account",
} as const;
