/**
 * Fee cap for a protected account's gasless transaction (issue 1140).
 *
 * The paymaster quotes its fee before the account has signed, so the quote
 * cannot include the post-quantum verification (about 31M L2 gas for either
 * scheme; 47M to 51M for Falcon on the original Sepolia class). At execute it re-estimates with the real
 * signer's output, refuses when that exceeds the forwarder transfer the user
 * signed, and otherwise charges only the real fee. That transfer is therefore
 * a cap: for a protected account the wallet raises it, before signing, to a
 * bound it sets itself, never above the independent ceiling or the amount the
 * user reviewed.
 *
 * Trust boundary: the raised body is validated again in full by
 * `validateGaslessTypedData`, so it differs from the paymaster's only in that
 * one amount.
 */
import { isRecord } from "@bramble/core/json";
import { UINT128_LIMIT } from "@bramble/wallet-model/networks";
import {
  type AcceptedGaslessTypedData,
  type RefusedGaslessTypedData,
  validateGaslessTypedData,
} from "./gasless-typed-data";

const hex = (value: bigint): string => `0x${value.toString(16)}`;

/**
 * `value` with its last call's transfer amount set to `cap`, or null when the
 * body is not shaped as a fee transfer. Never mutates `value`.
 */
export const withGaslessFeeCap = (value: unknown, cap: bigint): unknown => {
  if (cap <= 0n || cap >= UINT128_LIMIT * UINT128_LIMIT || !isRecord(value)) return null;
  const message = value["message"];
  const calls = isRecord(message) ? message["Calls"] : null;
  const fee = Array.isArray(calls) ? calls[calls.length - 1] : null;
  const calldata = isRecord(fee) ? fee["Calldata"] : null;
  if (!isRecord(message) || !Array.isArray(calls) || !isRecord(fee) || !Array.isArray(calldata)) {
    return null;
  }
  if (calldata.length !== 3) return null;
  const raisedFee = {
    ...fee,
    Calldata: [calldata[0], hex(cap % UINT128_LIMIT), hex(cap / UINT128_LIMIT)],
  };
  return { ...value, message: { ...message, Calls: [...calls.slice(0, -1), raisedFee] } };
};

/**
 * The paymaster's body validated as usual, then, when `raiseTo` is set and
 * above the quoted transfer, raised to `raiseTo` and validated again with
 * `raiseTo` as its maximum. The ceiling still bounds the raised amount.
 */
export const validateGaslessQuote = (
  input: Parameters<typeof validateGaslessTypedData>[0] & { readonly raiseTo?: bigint },
): AcceptedGaslessTypedData | RefusedGaslessTypedData => {
  const { raiseTo, ...checked } = input;
  const validated = validateGaslessTypedData(checked);
  if (!validated.ok || raiseTo === undefined || raiseTo <= validated.feeAmount) return validated;
  const raised = withGaslessFeeCap(validated.typedData, raiseTo);
  if (raised === null) return { ok: false, reason: "shape" };
  return validateGaslessTypedData({ ...checked, quotedMax: raiseTo, value: raised });
};

/**
 * The cap a protected account signs: the independent ceiling, held to the
 * amount the user reviewed when there is one.
 */
export const protectedGaslessCap = (ceiling: bigint, reviewed?: bigint): bigint =>
  reviewed === undefined || reviewed > ceiling ? ceiling : reviewed;

/**
 * The `raiseTo` field for {@link validateGaslessQuote}: present only for a
 * post-quantum account. `reviewed` is the amount the user saw, as decimal
 * digits; at submission the cap never exceeds it.
 */
export const gaslessCapRaise = (
  postQuantum: boolean | undefined,
  ceiling: bigint,
  reviewed?: string,
): { readonly raiseTo?: bigint } =>
  postQuantum === true
    ? {
        raiseTo: protectedGaslessCap(
          ceiling,
          reviewed === undefined ? undefined : BigInt(reviewed),
        ),
      }
    : {};
