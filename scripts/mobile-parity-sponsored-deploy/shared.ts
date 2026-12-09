/**
 * Inputs every sponsored-deploy block shares: undeployed accounts keyed by the published parity
 * phrase's first Sepolia public key (OpenZeppelin 3.0 is that phrase's own account 0), the relay
 * replies, and a scripted transport that records each request exactly as it was sent.
 */
import { argentAccountConstructorCalldata } from "@bramble/starknet/account-contracts";
import {
  BRAAVOS_DEPLOYMENT_CLASS_HASH,
  XVERSE_ARGENT_CLASS_HASH,
} from "@bramble/wallet-model/account-families";
import {
  type AccountRef,
  ARGENT_ACCOUNT_CLASS_HASH,
  OPENZEPPELIN_ACCOUNT_CLASS_HASH,
} from "@bramble/wallet-model/accounts";
import { hash } from "starknet";
import { computeParityAccounts } from "../mobile-parity";

/** The parity phrase's account 0 on Sepolia (OpenZeppelin): its public key keys every account. */
const parity = (await computeParityAccounts()).find(
  (vector) => vector.accountIndex === 0 && vector.networkId === "SN_SEPOLIA",
);
if (!parity) throw new Error("no Sepolia parity account 0");
export const PUBLIC_KEY = parity.publicKeyX;

/** OpenZeppelin 0.8.1: a real account class the gateway does not sponsor. */
export const OLDER_OZ_CLASS_HASH =
  "0x61dac032f228abef9c6626f995015233097ae253a7f72d68552db02f2971b8f";
/** Argent 0.3.1: a real Argent class the gateway does not sponsor. */
export const OLDER_ARGENT_CLASS_HASH =
  "0x29927c8af6bccf3f6fda035981e765a7bdbf18a2dc0d630494f8758aa908e2b";

const base = (address: string, classHash: string) => ({
  address,
  classHash,
  derivation: { accountIndex: 0, addressIndex: 0, kind: "starknet-bip44" as const },
  id: `SN_SEPOLIA:${address}`,
  networkId: "SN_SEPOLIA" as const,
  publicKeyX: PUBLIC_KEY,
  publicKeyY: "0x2",
});

/** An undeployed OpenZeppelin account at `classHash` (salt and calldata the public key). */
export const ozAccountAt = (classHash: string): AccountRef => ({
  ...base(hash.calculateContractAddressFromHash(PUBLIC_KEY, classHash, [PUBLIC_KEY], 0), classHash),
  accountContractType: "openzeppelin",
});

/** An undeployed Argent account (salt the public key, no guardian) at `classHash`. */
const argentAccountAt = (classHash: string): AccountRef => ({
  ...base(
    hash.calculateContractAddressFromHash(
      PUBLIC_KEY,
      classHash,
      [...argentAccountConstructorCalldata(PUBLIC_KEY)],
      0,
    ),
    classHash,
  ),
  accountContractType: "argent",
  deploymentSalt: PUBLIC_KEY,
});

export const OZ = ozAccountAt(OPENZEPPELIN_ACCOUNT_CLASS_HASH);
export const ARGENT = argentAccountAt(ARGENT_ACCOUNT_CLASS_HASH);
export const XVERSE = argentAccountAt(XVERSE_ARGENT_CLASS_HASH);
export const BRAAVOS: AccountRef = {
  ...OZ,
  accountContractType: "braavos",
  classHash: BRAAVOS_DEPLOYMENT_CLASS_HASH,
  deploymentSalt: PUBLIC_KEY,
};

/** The relay URL the handler suites turn on for Sepolia. */
export const RELAY_URL = "https://gateway.test/sponsor";
const RPC_ID = "bramble-strk20";

/** One scripted relay answer: a body with a status, `fill` bytes of "x", or a transport failure. */
export type Reply =
  | { readonly status: number; readonly body: string }
  | { readonly status: number; readonly fill: number }
  | { readonly throws: true };

export const jsonReply = (value: unknown, status = 200): Reply => ({
  body: JSON.stringify(value),
  status,
});
export const rpcReply = (fields: object, status = 200): Reply =>
  jsonReply({ id: RPC_ID, jsonrpc: "2.0", ...fields }, status);

/** One request as the extension sent it: the body is the exact text posted. */
export type Sent = {
  readonly body: string;
  readonly credentials: string | null;
  readonly headers: Record<string, string>;
  readonly method: string;
  readonly redirect: string | null;
  readonly referrerPolicy: string | null;
  readonly url: string;
};

const respond = (reply: Reply): Response => {
  if ("throws" in reply) throw new TypeError("network down");
  if ("fill" in reply) return new Response("x".repeat(reply.fill), { status: reply.status });
  return new Response(reply.body, { status: reply.status });
};

/**
 * A relay transport. A quote is answered by `quote` (default: the request's own deployment and
 * parameters echoed), an execute by `execute` in turn; each request is recorded in `sent`.
 */
export const scriptedRelay = (input: {
  readonly execute?: readonly Reply[];
  readonly quote?: Reply | ((request: Echo) => Reply);
}) => {
  const sent: Sent[] = [];
  let executes = 0;
  const http = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === "string" ? init.body : "";
    sent.push({
      body,
      credentials: init?.credentials ?? null,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      method: init?.method ?? "GET",
      redirect: init?.redirect ?? null,
      referrerPolicy: init?.referrerPolicy ?? null,
      url: String(url),
    });
    const request = JSON.parse(body) as Echo & { readonly method: string };
    if (request.method === "paymaster_executeTransaction") {
      const reply = input.execute?.[executes];
      executes += 1;
      if (!reply) throw new Error("the script has no execute reply");
      return respond(reply);
    }
    const quote = input.quote ?? echo;
    return respond(typeof quote === "function" ? quote(request) : quote);
  };
  return { http, sent };
};

/** The fields of a request a sponsoring relay echoes. */
export type Echo = {
  readonly params: {
    readonly parameters: unknown;
    readonly transaction: { readonly deployment: unknown };
  };
};

/** A relay that sponsors: its quote echoes the request's deployment and parameters. */
const echo = (request: Echo): Reply =>
  rpcReply({
    result: {
      deployment: request.params.transaction.deployment,
      parameters: request.params.parameters,
      type: "deploy",
    },
  });

export const ACCEPTED: Reply = rpcReply({ result: { transaction_hash: "0x5ab" } });
export const LOST: Reply = { body: "bad gateway", status: 502 };
/** A clean JSON-RPC refusal naming `message`, served with `status`. */
export const refusal = (message: string, status = 200, code = -32000): Reply =>
  rpcReply({ error: { code, message } }, status);

/** What a failure looks like in the fixture: its class and sentence. */
export const thrown = (error: unknown): object =>
  error instanceof Error
    ? { message: error.message, name: error.name }
    : { message: String(error), name: "unknown" };
