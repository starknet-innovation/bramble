/**
 * Post-quantum recovery coordinates (issue 1140): only this wallet's own
 * OpenZeppelin ladder carries one, a created protected account keys apart from
 * the plain account of its index and from the other creation scheme, and a
 * malformed coordinate fails closed in both the selection and the candidate.
 */
import { describe, expect, test } from "bun:test";
import {
  isCreationPqCoordinate,
  isRecoveryAccountCandidate,
  isRecoveryAccountSelection,
  recoverySelectionKey,
} from "@bramble/wallet-model/recovery";

const pq = { addressScheme: 1, mode: 1, scheme: 1 } as const;
const plain = { accountContractType: "openzeppelin", accountIndex: 3 } as const;

describe("post-quantum recovery coordinates", () => {
  test("only an OpenZeppelin selection without an address may carry one", () => {
    expect(isRecoveryAccountSelection({ ...plain, pq })).toBe(true);
    expect(isRecoveryAccountSelection({ ...plain, derivation: "starknet-bip44", pq })).toBe(true);
    expect(isRecoveryAccountSelection({ accountContractType: "argent", accountIndex: 3, pq })).toBe(
      false,
    );
    expect(
      isRecoveryAccountSelection({ accountContractType: "braavos", accountIndex: 3, pq }),
    ).toBe(false);
  });

  test("a malformed coordinate is refused", () => {
    for (const bad of [
      { ...pq, scheme: 3 },
      { ...pq, addressScheme: 0 },
      { ...pq, mode: 0 },
      { ...pq, extra: true },
      { addressScheme: 1, scheme: 1 },
      null,
    ]) {
      expect(isRecoveryAccountSelection({ ...plain, pq: bad })).toBe(false);
    }
  });

  test("the protected account keys apart from the plain one and per creation scheme", () => {
    const keys = new Set([
      recoverySelectionKey(plain),
      recoverySelectionKey({ ...plain, pq }),
      recoverySelectionKey({ ...plain, pq: { ...pq, addressScheme: 2, scheme: 2 } }),
    ]);
    expect(keys.size).toBe(3);
    // The current signer does not move the account: same creation scheme, same key.
    expect(recoverySelectionKey({ ...plain, pq: { ...pq, mode: 2, scheme: 2 } })).toBe(
      recoverySelectionKey({ ...plain, pq }),
    );
  });

  test("candidates validate their coordinate", () => {
    const candidate = {
      account: {
        accountContractType: "openzeppelin" as const,
        address: "0x1",
        classHash: "0x5678",
        derivation: { accountIndex: 3, addressIndex: 0, kind: "starknet-bip44" as const },
        id: "SN_SEPOLIA:0x1",
        networkId: "SN_SEPOLIA" as const,
        publicKeyX: "0x4",
        publicKeyY: "0x5",
      },
      deployed: false,
      funded: true,
    };
    if (!isRecoveryAccountCandidate(candidate)) {
      throw new Error("fixture candidate must be valid without a coordinate");
    }
    expect(isRecoveryAccountCandidate({ ...candidate, pq })).toBe(true);
    expect(isRecoveryAccountCandidate({ ...candidate, pq: { ...pq, mode: 9 } })).toBe(false);
  });

  test("an undeployed account can only be at its creation signer", () => {
    expect(isCreationPqCoordinate(pq)).toBe(true);
    expect(isCreationPqCoordinate({ ...pq, mode: 2 })).toBe(false);
    expect(isCreationPqCoordinate({ ...pq, scheme: 2 })).toBe(false);
  });

  test("an upgrade marker rides only on a plain own OpenZeppelin pick", () => {
    const pqUpgraded = { mode: 1, scheme: 2 };
    expect(isRecoveryAccountSelection({ ...plain, pqUpgraded })).toBe(true);
    expect(isRecoveryAccountSelection({ ...plain, pq, pqUpgraded })).toBe(false);
    expect(
      isRecoveryAccountSelection({ accountContractType: "argent", accountIndex: 3, pqUpgraded }),
    ).toBe(false);
    for (const bad of [{ mode: 3, scheme: 1 }, { scheme: 1 }, { extra: 1, mode: 1, scheme: 1 }]) {
      expect(isRecoveryAccountSelection({ ...plain, pqUpgraded: bad })).toBe(false);
    }
  });
});
