/**
 * Serialized local registry for stable Argent accounts, frozen V3 intents, and durable operation
 * claims. Invalid legacy OpenZeppelin records are ignored and can never become executable intents.
 */
import { isRecord } from "@bramble/core/json";
import type { KeyValueStore } from "@bramble/store/kv";
import { serializeStoreMutations } from "@bramble/store/mutation";
import { type AddressBookEntry, withAddressBookId } from "@bramble/wallet-model/preferences";
import {
  claimOperationIn,
  removeMultisigIn,
  renameMultisigIn,
  type ShapeMutation,
  type StoredShape,
  updateCurrentConfigIn,
  upsertIntentIn,
  upsertMultisigIn,
} from "./repository-mutations";
import {
  type ArgentMultisigCurrentConfig,
  type ArgentMultisigOperationRecord,
  type ArgentMultisigRecord,
  type ArgentMultisigSigningIntent,
  isArgentMultisigOperationRecord,
  isArgentMultisigRecord,
  isArgentMultisigSigningIntent,
} from "./repository-schema";

/**
 * Re-export persisted shapes from the pure validation module.
 */
export type {
  ArgentMultisigConfigSnapshot,
  ArgentMultisigCurrentConfig,
  ArgentMultisigIntentState,
  ArgentMultisigOperationRecord,
  ArgentMultisigRecord,
  ArgentMultisigSigningIntent,
} from "./repository-schema";

/**
 * Re-export deterministic ids and trust-boundary validators.
 */
export {
  argentMultisigIntentId,
  argentMultisigOperationId,
  canReplaceArgentMultisigSigningIntent,
  isArgentMultisigCurrentConfig,
  isArgentMultisigOperationRecord,
  isArgentMultisigRecord,
  isArgentMultisigSigningIntent,
} from "./repository-schema";

/** Marks an intent stale for a reason that never weakens a recorded one (mc-wallet 673). */
export { staleArgentMultisigIntent } from "./stale-intent";
/**
 * Re-export the local stale reason and outcome (mc-wallet 673).
 */
export type { ArgentMultisigStaleOutcome, ArgentMultisigStaleReason } from "./stale-reason";

/**
 * Browser storage key for the new Argent-only registry format.
 */
export const MULTISIG_STORE_KEY = "bramble:argent-multisigs:v2";

/** Shared accounts the registry holds; mirrored by the mobile core. */
export { MAX_MULTISIGS } from "./repository-mutations";

/**
 * Trusted-recipient projection of one watched shared account.
 */
export const multisigAddressBookEntry = (record: ArgentMultisigRecord): AddressBookEntry =>
  withAddressBookId({
    address: record.address,
    label: record.name ?? "Argent multisig",
    networkId: record.networkId,
  });

/**
 * Mutation outcome. Invalid and conflicting data is refused without writes.
 */
export type MultisigStoreWriteResult = "conflict" | "full" | "invalid" | "stored" | "unauthorized";

/**
 * Persistent registry API used by privileged background orchestration.
 */
export type MultisigStore = {
  readonly claimOperation: (
    record: ArgentMultisigOperationRecord,
  ) => Promise<"claimed" | "exists" | "full" | "invalid">;
  readonly getIntent: (id: string) => Promise<ArgentMultisigSigningIntent | null>;
  readonly getOperation: (id: string) => Promise<ArgentMultisigOperationRecord | null>;
  readonly listIntents: () => Promise<readonly ArgentMultisigSigningIntent[]>;
  readonly listMultisigs: () => Promise<readonly ArgentMultisigRecord[]>;
  readonly listOperations: () => Promise<readonly ArgentMultisigOperationRecord[]>;
  readonly recoverSigningClaims: () => Promise<number>;
  readonly releaseOperation: (id: string) => Promise<void>;
  readonly removeIntent: (
    id: string,
    isAuthorized?: () => boolean,
  ) => Promise<"missing" | "removed" | "unauthorized">;
  readonly removeMultisig: (
    id: string,
    isAuthorized?: () => boolean,
  ) => Promise<"removed" | "unauthorized">;
  /**
   * Changes only the display name. An empty name clears it. A missing id, or a
   * name the record validator would reject, is `invalid` and writes nothing.
   * Authorization is checked before the write and after it; a lapse rolls the
   * previous record back.
   */
  readonly renameMultisig: (
    id: string,
    name: string | undefined,
    isAuthorized?: () => boolean,
  ) => Promise<MultisigStoreWriteResult>;
  readonly setOperationHash: (id: string, transactionHash: string) => Promise<void>;
  readonly updateCurrentConfig: (
    id: string,
    expected: ArgentMultisigCurrentConfig,
    next: ArgentMultisigCurrentConfig,
    isAuthorized?: () => boolean,
  ) => Promise<MultisigStoreWriteResult>;
  readonly upsertIntent: (
    record: ArgentMultisigSigningIntent,
    isAuthorized?: () => boolean,
  ) => Promise<MultisigStoreWriteResult>;
  readonly upsertMultisig: (
    record: ArgentMultisigRecord,
    isAuthorized?: () => boolean,
  ) => Promise<MultisigStoreWriteResult>;
  /**
   * `upsertMultisig` that never adds a record: a missing id is `invalid`. Reads
   * off the active-state lane enrich through it, so a late write cannot
   * re-create a record the user removed meanwhile (Sherlock 225). The incoming
   * name is ignored, so a rename or a clear survives an enrich that still
   * holds the name it read before its chain round trip.
   */
  readonly enrichMultisig: (
    record: ArgentMultisigRecord,
    isAuthorized?: () => boolean,
  ) => Promise<MultisigStoreWriteResult>;
};

const EMPTY_SHAPE: StoredShape = { intents: [], multisigs: [], operations: [] };

const readShape = async (store: KeyValueStore): Promise<StoredShape> => {
  const stored = await store.get(MULTISIG_STORE_KEY);
  if (!isRecord(stored)) {
    return EMPTY_SHAPE;
  }
  const multisigs = Array.isArray(stored["multisigs"])
    ? stored["multisigs"].filter(isArgentMultisigRecord)
    : [];
  const accountIds = new Set(multisigs.map((record) => record.id));
  return {
    intents: Array.isArray(stored["intents"])
      ? stored["intents"]
          .filter(isArgentMultisigSigningIntent)
          .filter((intent) => accountIds.has(intent.accountId))
      : [],
    multisigs,
    operations: Array.isArray(stored["operations"])
      ? stored["operations"]
          .filter(isArgentMultisigOperationRecord)
          .filter((operation) => accountIds.has(operation.accountId))
      : [],
  };
};

const writeShape = async (store: KeyValueStore, shape: StoredShape): Promise<void> => {
  await store.set(MULTISIG_STORE_KEY, {
    intents: [...shape.intents],
    multisigs: [...shape.multisigs],
    operations: [...shape.operations],
  });
};

// Applies one record mutation under the caller's authorization, checked before
// the read, before the write and after it; a lost authorization rolls back.
const commitAuthorized = async (
  read: () => Promise<StoredShape>,
  write: (shape: StoredShape) => Promise<void>,
  isAuthorized: () => boolean,
  mutate: (shape: StoredShape) => ShapeMutation,
): Promise<MultisigStoreWriteResult> => {
  if (!isAuthorized()) return "unauthorized";
  const previous = await read();
  const mutation = mutate(previous);
  if (mutation.result !== "stored") return mutation.result;
  if (!isAuthorized()) return "unauthorized";
  await write(mutation.shape);
  if (isAuthorized()) return "stored";
  await write(previous);
  return "unauthorized";
};

const createStoreMethods = (
  read: () => Promise<StoredShape>,
  write: (shape: StoredShape) => Promise<void>,
): MultisigStore => ({
  async claimOperation(record) {
    const claim = claimOperationIn(await read(), record);
    if (claim.result === "claimed") {
      await write(claim.shape);
    }
    return claim.result;
  },
  async getIntent(id) {
    return (await read()).intents.find((record) => record.id === id) ?? null;
  },
  async getOperation(id) {
    return (await read()).operations.find((record) => record.id === id) ?? null;
  },
  async listIntents() {
    return [...(await read()).intents].reverse();
  },
  async listMultisigs() {
    return [...(await read()).multisigs].reverse();
  },
  async listOperations() {
    return [...(await read()).operations];
  },
  async recoverSigningClaims() {
    const shape = await read();
    const operations = shape.operations.filter((record) => record.kind !== "sign");
    const recovered = shape.operations.length - operations.length;
    if (recovered > 0) {
      await write({ ...shape, operations });
    }
    return recovered;
  },
  async releaseOperation(id) {
    const shape = await read();
    await write({
      ...shape,
      operations: shape.operations.filter((record) => record.id !== id),
    });
  },
  async removeIntent(id, isAuthorized = () => true) {
    if (!isAuthorized()) return "unauthorized";
    const previous = await read();
    const intent = previous.intents.find((record) => record.id === id);
    if (!intent) return "missing";
    if (!isAuthorized()) return "unauthorized";
    await write({
      ...previous,
      intents: previous.intents.filter((record) => record.id !== id),
      operations: previous.operations.filter(
        (record) => record.target !== intent.prepared.transactionHash,
      ),
    });
    if (isAuthorized()) return "removed";
    await write(previous);
    return "unauthorized";
  },
  async removeMultisig(id, isAuthorized = () => true) {
    if (!isAuthorized()) return "unauthorized";
    const previous = await read();
    const next = removeMultisigIn(previous, id);
    if (!isAuthorized()) return "unauthorized";
    await write(next);
    if (!isAuthorized()) {
      await write(previous);
      return "unauthorized";
    }
    return "removed";
  },
  async renameMultisig(id, name, isAuthorized = () => true) {
    return commitAuthorized(read, write, isAuthorized, (shape) =>
      renameMultisigIn(shape, id, name),
    );
  },
  async setOperationHash(id, transactionHash) {
    const shape = await read();
    const target = shape.operations.find((record) => record.id === id);
    if (!target) {
      return;
    }
    const updated = { ...target, transactionHash };
    if (!isArgentMultisigOperationRecord(updated)) {
      return;
    }
    await write({
      ...shape,
      operations: shape.operations.map((record) => (record.id === id ? updated : record)),
    });
  },
  async updateCurrentConfig(id, expected, next, isAuthorized = () => true) {
    return commitAuthorized(read, write, isAuthorized, (shape) =>
      updateCurrentConfigIn(shape, id, expected, next),
    );
  },
  async upsertIntent(record, isAuthorized = () => true) {
    return commitAuthorized(read, write, isAuthorized, (shape) => upsertIntentIn(shape, record));
  },
  async enrichMultisig(record, isAuthorized = () => true) {
    const { name: _name, ...withoutName } = record;
    return commitAuthorized(read, write, isAuthorized, (shape) =>
      shape.multisigs.some((stored) => stored.id === record.id)
        ? upsertMultisigIn(shape, withoutName)
        : { result: "invalid", shape },
    );
  },
  async upsertMultisig(record, isAuthorized = () => true) {
    return commitAuthorized(read, write, isAuthorized, (shape) => upsertMultisigIn(shape, record));
  },
});

/**
 * Creates the persistent, serialized Argent multisig registry.
 */
export const createMultisigStore = ({ store }: { readonly store: KeyValueStore }): MultisigStore =>
  serializeStoreMutations<MultisigStore>(
    createStoreMethods(
      () => readShape(store),
      (shape) => writeShape(store, shape),
    ),
    ["getIntent", "getOperation", "listIntents", "listMultisigs", "listOperations"],
  );

/**
 * Creates an isolated in-memory registry for tests and explicit fallback use.
 */
export const memoryMultisigStore = (): MultisigStore => {
  let shape = EMPTY_SHAPE;
  return serializeStoreMutations<MultisigStore>(
    createStoreMethods(
      async () => shape,
      async (next) => {
        shape = next;
      },
    ),
    ["getIntent", "getOperation", "listIntents", "listMultisigs", "listOperations"],
  );
};
