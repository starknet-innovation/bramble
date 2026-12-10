/**
 * Quantum protection preparations (issue 1140, review finding 3): each has an
 * unguessable id, is frozen, is handed out once for exactly that id and only
 * under the unlock it was prepared in, and a newer review of the same account
 * replaces it, so only the review the panel displays last can be confirmed.
 */
import { describe, expect, test } from "bun:test";
import { createQuantumPreparations } from "../../../apps/extension/src/background/accounts/quantum-preparations";

const live = { generation: 1, isCurrent: () => true };
const prep = (accountId: string, scheme = 1) => ({ accountId, scheme });

describe("quantum preparations", () => {
  test("ids are random UUIDs, not derived from the account or scheme", () => {
    const store = createQuantumPreparations<ReturnType<typeof prep>>();
    const first = store.put(prep("SN_SEPOLIA:0x1"), live);
    const second = store.put(prep("SN_SEPOLIA:0x2"), live);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain("0x1");
    expect(store.take("SN_SEPOLIA:0x1:1")).toBeNull();
  });

  test("taken once, frozen, and only for the exact id", () => {
    const store = createQuantumPreparations<ReturnType<typeof prep>>();
    const id = store.put(prep("SN_SEPOLIA:0x1"), live);
    const taken = store.take(id);
    expect(taken).toEqual(prep("SN_SEPOLIA:0x1"));
    expect(Object.isFrozen(taken)).toBe(true);
    expect(store.take(id)).toBeNull();
  });

  test("a newer review of the same account replaces the older one", () => {
    const store = createQuantumPreparations<ReturnType<typeof prep>>();
    const older = store.put(prep("SN_SEPOLIA:0x1", 1), live);
    const newer = store.put(prep("SN_SEPOLIA:0x1", 2), live);
    expect(store.take(older)).toBeNull();
    expect(store.take(newer)?.scheme).toBe(2);
  });

  test("a lock or re-unlock voids it", () => {
    const store = createQuantumPreparations<ReturnType<typeof prep>>();
    const id = store.put(prep("SN_SEPOLIA:0x1"), { generation: 1, isCurrent: () => false });
    expect(store.take(id)).toBeNull();
  });
});
