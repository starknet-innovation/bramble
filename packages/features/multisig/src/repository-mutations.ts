/**
 * Pure record mutations for the Argent multisig registry. The store applies
 * them under its authorization and rollback checks; nothing here touches the
 * key-value store.
 */
import { MULTISIG_LIMITS } from "@bramble/multisig/chain";
import { intentPlacement, isTerminalIntent } from "./intent-capacity";
import {
  type ArgentMultisigCurrentConfig,
  type ArgentMultisigOperationRecord,
  type ArgentMultisigRecord,
  type ArgentMultisigSigningIntent,
  canReplaceArgentMultisigSigningIntent,
  isArgentMultisigCurrentConfig,
  isArgentMultisigOperationRecord,
  isArgentMultisigRecord,
  isArgentMultisigSigningIntent,
} from "./repository-schema";

/** Shared accounts the registry holds; mirrored by the mobile core. */
export const MAX_MULTISIGS = 20;
const MAX_OPERATIONS = 100;

/**
 * Persisted registry shape. Invalid records are dropped by the reader before a
 * mutation sees them.
 */
export type StoredShape = {
  readonly intents: readonly ArgentMultisigSigningIntent[];
  readonly multisigs: readonly ArgentMultisigRecord[];
  readonly operations: readonly ArgentMultisigOperationRecord[];
};

/**
 * One pure mutation. A non-`stored` result leaves the previous shape in place.
 */
export type ShapeMutation = {
  readonly result: "conflict" | "full" | "invalid" | "stored" | "unauthorized";
  readonly shape: StoredShape;
};

const sameCurrentConfig = (
  left: ArgentMultisigCurrentConfig | undefined,
  right: ArgentMultisigCurrentConfig | undefined,
): boolean => {
  if (!left || !right) {
    return left === right;
  }
  return (
    left.threshold === right.threshold &&
    left.signerPublicKeys.length === right.signerPublicKeys.length &&
    left.signerPublicKeys.every((key, index) => key === right.signerPublicKeys[index])
  );
};

const effectiveCurrentConfig = (
  record: ArgentMultisigRecord,
): ArgentMultisigCurrentConfig | undefined => record.currentConfig ?? record.deployment;

/**
 * Inserts or refreshes one watched account. A refresh that omits `name` keeps
 * the name already stored, so a later import cannot wipe a rename.
 */
export const upsertMultisigIn = (
  shape: StoredShape,
  record: ArgentMultisigRecord,
): ShapeMutation => {
  if (!isArgentMultisigRecord(record)) {
    return { result: "invalid", shape };
  }
  const existing = shape.multisigs.findIndex((stored) => stored.id === record.id);
  if (existing >= 0) {
    const current = shape.multisigs[existing];
    const incomingConfig = effectiveCurrentConfig(record);
    const enrichesAddressOnlyWatch =
      current !== undefined &&
      current.deployment === undefined &&
      effectiveCurrentConfig(current) === undefined &&
      incomingConfig !== undefined &&
      (record.currentConfig === undefined ||
        record.deployment === undefined ||
        sameCurrentConfig(record.currentConfig, record.deployment));
    if (
      !current ||
      current.accountContractType !== record.accountContractType ||
      current.address !== record.address ||
      current.classHash !== record.classHash ||
      current.networkId !== record.networkId ||
      (!enrichesAddressOnlyWatch &&
        (JSON.stringify(current.deployment) !== JSON.stringify(record.deployment) ||
          !sameCurrentConfig(effectiveCurrentConfig(current), effectiveCurrentConfig(record))))
    ) {
      return { result: "conflict", shape };
    }
    return {
      result: "stored",
      shape: {
        ...shape,
        multisigs: shape.multisigs.map((stored, index) =>
          index === existing && current?.name && record.name === undefined
            ? { ...record, name: current.name }
            : index === existing
              ? record
              : stored,
        ),
      },
    };
  }
  if (shape.multisigs.length >= MAX_MULTISIGS) {
    return { result: "full", shape };
  }
  return { result: "stored", shape: { ...shape, multisigs: [...shape.multisigs, record] } };
};

/**
 * Replaces the chain-observed signer set when it still matches `expected`.
 */
export const updateCurrentConfigIn = (
  shape: StoredShape,
  id: string,
  expected: ArgentMultisigCurrentConfig,
  next: ArgentMultisigCurrentConfig,
): ShapeMutation => {
  if (!isArgentMultisigCurrentConfig(expected) || !isArgentMultisigCurrentConfig(next)) {
    return { result: "invalid", shape };
  }
  const index = shape.multisigs.findIndex((record) => record.id === id);
  const record = shape.multisigs[index];
  if (!record) {
    return { result: "invalid", shape };
  }
  if (!sameCurrentConfig(effectiveCurrentConfig(record), expected)) {
    return { result: "conflict", shape };
  }
  return {
    result: "stored",
    shape: {
      ...shape,
      multisigs: shape.multisigs.map((stored, current) =>
        current === index ? { ...stored, currentConfig: next } : stored,
      ),
    },
  };
};

const withoutSettledTally = (intent: ArgentMultisigSigningIntent): ArgentMultisigSigningIntent => {
  if (intent.state === "collecting" || intent.state === "ready") return intent;
  const { notFoundCount: _settled, ...rest } = intent;
  return rest;
};

/**
 * Inserts or replaces one frozen intent for an account that is still watched.
 * A tally of not-found reads is dropped once the intent leaves `collecting`
 * or `ready`, so writers that spread the intent need not know about it.
 */
export const upsertIntentIn = (
  shape: StoredShape,
  incoming: ArgentMultisigSigningIntent,
): ShapeMutation => {
  const record = withoutSettledTally(incoming);
  if (
    !isArgentMultisigSigningIntent(record) ||
    !shape.multisigs.some((account) => account.id === record.accountId)
  ) {
    return { result: "invalid", shape };
  }
  const existing = shape.intents.findIndex((intent) => intent.id === record.id);
  if (existing >= 0) {
    const current = shape.intents[existing];
    if (!current || !canReplaceArgentMultisigSigningIntent(current, record)) {
      return { result: "conflict", shape };
    }
    return {
      result: "stored",
      shape: {
        ...shape,
        intents: shape.intents.map((intent, index) => (index === existing ? record : intent)),
      },
    };
  }
  const placement = intentPlacement(shape.intents, record.accountId);
  if (!placement.fits) return { result: "full", shape };
  const evicted = placement.evict === undefined ? undefined : shape.intents[placement.evict];
  return {
    result: "stored",
    shape: {
      ...shape,
      intents: [...shape.intents.filter((intent) => intent !== evicted), record],
      operations: evicted
        ? shape.operations.filter(
            (operation) => operation.target !== evicted.prepared.transactionHash,
          )
        : shape.operations,
    },
  };
};

/**
 * Drops one watched account and every intent and claim that belonged to it.
 */
export const removeMultisigIn = (shape: StoredShape, id: string): StoredShape => ({
  intents: shape.intents.filter((intent) => intent.accountId !== id),
  multisigs: shape.multisigs.filter((record) => record.id !== id),
  operations: shape.operations.filter((operation) => operation.accountId !== id),
});

const renamedRecord = (
  current: ArgentMultisigRecord,
  name: string | undefined,
): ArgentMultisigRecord | null => {
  if (name === undefined || name === "") {
    const { name: _name, ...rest } = current;
    return rest;
  }
  if (name.length > MULTISIG_LIMITS.nameLength || name.trim() !== name) {
    return null;
  }
  return { ...current, name };
};

/**
 * Changes only `name`. An empty name clears it. An unknown id, or a name the
 * record validator would reject, changes nothing.
 */
export const renameMultisigIn = (
  shape: StoredShape,
  id: string,
  name: string | undefined,
): ShapeMutation => {
  const index = shape.multisigs.findIndex((record) => record.id === id);
  const current = shape.multisigs[index];
  const next = current === undefined ? null : renamedRecord(current, name);
  if (!next || !isArgentMultisigRecord(next)) {
    return { result: "invalid", shape };
  }
  return {
    result: "stored",
    shape: {
      ...shape,
      multisigs: shape.multisigs.map((record, currentIndex) =>
        currentIndex === index ? next : record,
      ),
    },
  };
};

/**
 * Claims one durable operation, evicting a terminal claim when the log is full.
 */
export const claimOperationIn = (
  shape: StoredShape,
  record: ArgentMultisigOperationRecord,
): {
  readonly result: "claimed" | "exists" | "full" | "invalid";
  readonly shape: StoredShape;
} => {
  if (
    !isArgentMultisigOperationRecord(record) ||
    !shape.multisigs.some((account) => account.id === record.accountId)
  ) {
    return { result: "invalid", shape };
  }
  if (shape.operations.some((stored) => stored.id === record.id)) {
    return { result: "exists", shape };
  }
  if (shape.operations.length >= MAX_OPERATIONS) {
    const terminalTargets = new Set(
      shape.intents.filter(isTerminalIntent).map((intent) => intent.prepared.transactionHash),
    );
    const evict = shape.operations.findIndex((operation) => terminalTargets.has(operation.target));
    if (evict < 0) {
      return { result: "full", shape };
    }
    return {
      result: "claimed",
      shape: {
        ...shape,
        operations: [...shape.operations.filter((_, index) => index !== evict), record],
      },
    };
  }
  return {
    result: "claimed",
    shape: { ...shape, operations: [...shape.operations, record] },
  };
};
