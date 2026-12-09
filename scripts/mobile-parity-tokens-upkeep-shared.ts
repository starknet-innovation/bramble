/**
 * Seeding and reading helpers shared by the token upkeep parity blocks
 * (`mobile-parity-tokens-upkeep.ts`).
 */
import { knownTokensForNetwork } from "@bramble/portfolio/token-registry";
import {
  createPreferencesStore,
  defaultWalletPreferences,
  PREFERENCES_STORE_KEY,
  type TokenConfig,
  type WalletPreferences,
} from "@bramble/settings/preferences";
import { createMemoryStore } from "@bramble/store/kv";
import { canonicalAddress } from "@bramble/wallet-model/networks";

/** `hex` in the padded spelling a stored token carries. */
export const padded = (hex: string): string => {
  const address = canonicalAddress(hex);
  if (address === null) throw new Error(`not a felt: ${hex}`);
  return address;
};

/** The curated SN_MAIN registry entry for `symbol`. */
export const curated = (symbol: string): TokenConfig => {
  const token = knownTokensForNetwork("SN_MAIN").find((entry) => entry.symbol === symbol);
  if (!token) throw new Error(`no curated ${symbol}`);
  return token;
};

const TOKEN_FIELDS = ["tokens", "hiddenTokens", "dappTokenIds", "removedTokens"] as const;

/** A stored preferences document's token fields, each only when the document has it. */
export const tokenFields = (stored: unknown): Record<string, unknown> | null =>
  stored === undefined
    ? null
    : Object.fromEntries(
        TOKEN_FIELDS.flatMap((field) => {
          const value = (stored as Record<string, unknown>)[field];
          return value === undefined ? [] : [[field, value]];
        }),
      );

/**
 * A memory store holding the extension's default preferences with `fields` over them and
 * `omit` left out, written as is (as an older build, or a hand edit, would have stored it), and
 * the real preferences store over it.
 */
export const seeded = async (
  fields: Partial<WalletPreferences>,
  omit: readonly (keyof WalletPreferences)[] = [],
) => {
  const kv = createMemoryStore();
  const document: Record<string, unknown> = { ...defaultWalletPreferences(), ...fields };
  for (const field of omit) delete document[field];
  await kv.set(PREFERENCES_STORE_KEY, document as never);
  return { kv, preferencesStore: createPreferencesStore({ store: kv }) };
};
