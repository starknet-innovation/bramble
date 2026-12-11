/**
 * Replies of the quantum protection messages (issue 1140), split from
 * ./quantum-ops so the runtime response union can name them without a cycle.
 * Public data only: a state, a scheme id, a fee, a preparation id.
 */
import type { FeeEstimate } from "@bramble/starknet/fee-bounds";
import type { PqScheme } from "@bramble/wallet-model/post-quantum";

/** The active account's protection, as the chain and the vault report it. */
type QuantumState =
  | { readonly kind: "imported"; readonly scheme: PqScheme }
  | { readonly kind: "off"; readonly scheme: PqScheme }
  | { readonly kind: "on"; readonly scheme: PqScheme }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown" };

/** `wallet.quantumStatus` and `wallet.quantumPrepare` replies. */
export type QuantumResponse =
  | { readonly ok: true; readonly quantum: QuantumState }
  | {
      readonly ok: true;
      readonly quantumPreparation: {
        readonly id: string;
        readonly reviewedFee: FeeEstimate;
        readonly scheme: PqScheme;
      };
    };
