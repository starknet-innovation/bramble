/**
 * The journal step of an explicit account deployment: the same hook an invoke
 * reports its signed hash to ({@link journalSigned}), awaited after the
 * DEPLOY_ACCOUNT is signed and before it is sent, so whatever the caller keeps
 * already names the exact transaction by the time it can reach the network.
 */
import { WalletError } from "@bramble/core/errors";
import type { RpcProvider } from "starknet";
import { INVOKE_NOT_JOURNALED, journalSigned, type SignedInvoke } from "../rpc/provider";

/** A deployment's journal hook; see {@link journaledDeployProvider}. */
export type DeployJournal = (signed: SignedInvoke) => Promise<void>;

// `target`'s members, with `name` awaiting `journal` before it runs.
const hookedMember = <T extends object>(target: T, name: string, journal: () => Promise<void>) =>
  new Proxy(target, {
    get: (object, property): unknown => {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== "function") return value;
      if (property !== name) return value.bind(object);
      return async (...args: readonly unknown[]): Promise<unknown> => {
        await journal();
        return Reflect.apply(value, object, args);
      };
    },
  });

/**
 * `provider` with `onSigned` awaited right before a signed DEPLOY_ACCOUNT is
 * sent, named by `signedHash()`: the last hash the deployment's signer signed,
 * which for Braavos is the transaction hash, signed after its auxiliary one.
 * Estimates and reads pass through untouched. A deployment always signs nonce
 * 0. A rejected hook, or no signed hash to report, aborts the send before
 * anything leaves (see {@link journalSigned}). Without a hook, `provider`
 * itself.
 *
 * starknet.js sends through `provider.deployAccountContract` when it keeps the
 * provider it was given, and through a copy holding the same `channel` when it
 * does not (anything that is not an `RpcProvider` instance), so both carry the
 * hook. Each path reaches exactly one of them, so a send is journaled once.
 */
export const journaledDeployProvider = (
  provider: RpcProvider,
  senderAddress: string,
  signedHash: () => string | undefined,
  onSigned: DeployJournal | undefined,
): RpcProvider => {
  if (!onSigned) return provider;
  const journal = async (): Promise<void> => {
    const transactionHash = signedHash();
    if (transactionHash === undefined) throw new WalletError(INVOKE_NOT_JOURNALED);
    await journalSigned(onSigned, { nonce: "0x0", senderAddress, transactionHash });
  };
  const rawChannel: unknown = Reflect.get(provider, "channel", provider);
  const channel =
    typeof rawChannel === "object" && rawChannel !== null
      ? hookedMember(rawChannel, "deployAccount", journal)
      : rawChannel;
  const hooked = hookedMember(provider, "deployAccountContract", journal);
  return new Proxy(hooked, {
    get: (object, property): unknown =>
      property === "channel" ? channel : Reflect.get(object, property, object),
  });
};
