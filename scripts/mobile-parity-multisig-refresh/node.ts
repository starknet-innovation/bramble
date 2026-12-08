/**
 * The canned JSON-RPC node both blocks of the multisig-refresh fixture read through: a `fetch`
 * that records each request (method and params, in order) with the answer it fed back.
 */

/** A node's answer to one request; `transport` fails the fetch itself. */
export type Answer = { readonly result: unknown } | { readonly error: unknown } | "transport";

/** One request as sent (without its id) and the answer fed. */
export type Exchange = {
  readonly method: string;
  readonly params: unknown;
  readonly reply: Answer;
};

/** A `fetch` that answers with `respond` and appends every exchange to `log`. */
export const recordingFetch =
  (log: Exchange[], respond: (method: string, params: Record<string, unknown>) => Answer) =>
  async (_input: unknown, init?: RequestInit): Promise<Response> => {
    const request = JSON.parse(String(init?.body)) as {
      readonly id: number;
      readonly method: string;
      readonly params?: Record<string, unknown>;
    };
    const params = request.params ?? {};
    const reply = respond(request.method, params);
    log.push({ method: request.method, params, reply });
    if (reply === "transport") throw new TypeError("fetch failed");
    return new Response(JSON.stringify({ id: request.id, jsonrpc: "2.0", ...reply }), {
      headers: { "content-type": "application/json" },
      status: 200,
    });
  };

const sameHash = (left: unknown, right: string): boolean => {
  try {
    return typeof left === "string" && BigInt(left) === BigInt(right);
  } catch {
    return false;
  }
};

/** What the recover block's node knows: each hash's status answer and the account nonce. */
export type RecoverNode = {
  readonly nonce: string;
  readonly statuses: Readonly<Record<string, Answer>>;
};

/** Runs `run` with the global `fetch` answered by `node`, recording into `log`. */
export const cannedFetch = async <T>(
  log: Exchange[],
  node: RecoverNode,
  run: () => Promise<T>,
): Promise<T> => {
  const original = globalThis.fetch;
  globalThis.fetch = recordingFetch(log, (method, params) => {
    if (method === "starknet_getNonce") return { result: node.nonce };
    if (method === "starknet_getTransactionStatus") {
      const found = Object.entries(node.statuses).find(([hash]) =>
        sameHash(params["transaction_hash"], hash),
      );
      return found?.[1] ?? { error: { code: 29, message: "Transaction hash not found" } };
    }
    return { error: { code: -32601, message: "Method not found" } };
  }) as unknown as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
};
