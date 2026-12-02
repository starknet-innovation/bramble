/**
 * Display-name grammar for privileged Argent multisig messages. The same
 * predicate the deployment review uses, so a rename cannot store a name the
 * setup form would have refused.
 */
import { hasOnlyKnownKeys, isRecord } from "@bramble/core/json";
import { MULTISIG_LIMITS } from "@bramble/multisig/chain";
import { isAccountId } from "@bramble/wallet-model/accounts";

/**
 * A display name the multisig setup form accepts: absent, or a trimmed
 * non-empty string within {@link MULTISIG_LIMITS.nameLength}.
 */
export const isMultisigName = (value: unknown): value is string | undefined =>
  value === undefined ||
  (typeof value === "string" &&
    value.length > 0 &&
    value.length <= MULTISIG_LIMITS.nameLength &&
    value.trim() === value);

/**
 * Parses a display-name change. Omitting `name` clears it. Empty, untrimmed,
 * and over-long names are rejected here so the store never sees them.
 */
export const readRenameMultisigInput = (
  message: unknown,
): { readonly multisigId: string; readonly name?: string } | null =>
  isRecord(message) &&
  hasOnlyKnownKeys(message, ["multisigId", "name", "type"]) &&
  message["type"] === "wallet.renameMultisig" &&
  isAccountId(message["multisigId"]) &&
  isMultisigName(message["name"])
    ? {
        multisigId: message["multisigId"],
        ...(message["name"] === undefined ? {} : { name: message["name"] }),
      }
    : null;
