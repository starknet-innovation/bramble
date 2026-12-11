/**
 * Frozen quantum protection turn-ons awaiting their one confirm (issue 1140).
 *
 * Each preparation gets an unguessable id (`crypto.randomUUID`, so this module
 * is a reviewed random-id boundary), is frozen, and is bound to the unlock it
 * was prepared under. `take` hands it out once, for that exact id, only while
 * that unlock is still current; a new preparation for the same account
 * replaces the older one, so only the review the panel shows last can be
 * confirmed. Held in memory for the worker's lifetime only.
 */
import type { SessionAuthorization } from "../runtime/session";

/** At most this many preparations are held; the oldest is dropped first. */
const MAX_PREPARATIONS = 8;

type Held<T> = { readonly authorized: SessionAuthorization; readonly value: T };

/** A store of frozen preparations keyed by an unguessable id. */
export type QuantumPreparationStore<T extends { readonly accountId: string }> = {
  /** Freezes `value`, binds it to `authorized` and returns its new id. */
  readonly put: (value: T, authorized: SessionAuthorization) => string;
  /**
   * The preparation for exactly `id`, removed as it is returned; null when it
   * is unknown, already taken, replaced, or its unlock is no longer current.
   */
  readonly take: (id: string) => T | null;
};

/** Creates an empty store; `newId` is a seam for tests. */
export const createQuantumPreparations = <T extends { readonly accountId: string }>(
  newId: () => string = () => crypto.randomUUID(),
): QuantumPreparationStore<T> => {
  const held = new Map<string, Held<T>>();
  return {
    put(value, authorized) {
      for (const [id, entry] of held) {
        if (entry.value.accountId === value.accountId) held.delete(id);
      }
      while (held.size >= MAX_PREPARATIONS) {
        const oldest = held.keys().next().value;
        if (oldest === undefined) break;
        held.delete(oldest);
      }
      const id = newId();
      held.set(id, { authorized, value: Object.freeze({ ...value }) });
      return id;
    },
    take(id) {
      const entry = held.get(id);
      held.delete(id);
      return entry && entry.authorized.isCurrent() ? entry.value : null;
    },
  };
};
