/**
 * The client half (`privacy/src/paymaster/sponsored-deploy.ts` and `sponsored-deploy-rpc.ts`):
 *
 * - `classes`: `isSponsorableAccountClass` per class hash;
 * - `deployments`: `isSponsorableDeployment` per class and constructor calldata;
 * - `data`: `sponsoredDeploymentData` per deployment (the data, or the sentence it throws);
 * - `wire`: the exact request each call posts (`request`), `postSponsoredRelay`'s classification
 *   of one HTTP answer (`classify`), `quoteSponsoredDeploy` over echo variants (`quote`) and
 *   `submitSponsoredDeploy` over broadcast answers (`execute`).
 */
import {
  isSponsorableAccountClass,
  isSponsorableDeployment,
  quoteSponsoredDeploy,
  SPONSORED_DEPLOY_NETWORKS,
  type SponsoredDeploymentData,
  sponsoredDeploymentData,
  submitSponsoredDeploy,
} from "@bramble/privacy/sponsored-deploy";
import { accountDeployment } from "@bramble/starknet/deployment";
import {
  BRAAVOS_DEPLOYMENT_CLASS_HASH,
  XVERSE_ARGENT_CLASS_HASH,
} from "@bramble/wallet-model/account-families";
import {
  ARGENT_ACCOUNT_CLASS_HASH,
  OPENZEPPELIN_ACCOUNT_CLASS_HASH,
} from "@bramble/wallet-model/accounts";
import { postSponsoredRelay } from "../../packages/features/privacy/src/paymaster/sponsored-deploy-rpc";
import {
  ACCEPTED,
  ARGENT,
  jsonReply,
  LOST,
  OLDER_ARGENT_CLASS_HASH,
  OLDER_OZ_CLASS_HASH,
  OZ,
  PUBLIC_KEY,
  RELAY_URL,
  type Reply,
  refusal,
  rpcReply,
  scriptedRelay,
  thrown,
  XVERSE,
} from "./shared";

const pad = (felt: string): string => `0x${felt.slice(2).padStart(64, "0")}`;

const computeClasses = (): readonly object[] =>
  [
    ["OpenZeppelin 3.0", OPENZEPPELIN_ACCOUNT_CLASS_HASH],
    ["OpenZeppelin 3.0, padded", pad(OPENZEPPELIN_ACCOUNT_CLASS_HASH)],
    ["Argent 0.4.0", ARGENT_ACCOUNT_CLASS_HASH],
    ["Xverse Argent 0.4.0", XVERSE_ARGENT_CLASS_HASH],
    ["OpenZeppelin 0.8.1", OLDER_OZ_CLASS_HASH],
    ["Argent 0.3.1", OLDER_ARGENT_CLASS_HASH],
    ["Braavos deployment", BRAAVOS_DEPLOYMENT_CLASS_HASH],
    ["zero", "0x0"],
  ].map(([name, classHash]) => ({
    classHash,
    name,
    sponsorable: isSponsorableAccountClass(classHash ?? ""),
  }));

const computeDeployments = (): readonly object[] => {
  const oz = OPENZEPPELIN_ACCOUNT_CLASS_HASH;
  const argent = ARGENT_ACCOUNT_CLASS_HASH;
  const cases: readonly [string, string, readonly string[]][] = [
    ["OpenZeppelin [key]", oz, [PUBLIC_KEY]],
    ["OpenZeppelin [0]", oz, ["0x0"]],
    ["OpenZeppelin []", oz, []],
    ["OpenZeppelin [key, 1]", oz, [PUBLIC_KEY, "0x1"]],
    ["Argent [0, key, 1]", argent, ["0x0", PUBLIC_KEY, "0x1"]],
    ["Argent [0, 0, 1]", argent, ["0x0", "0x0", "0x1"]],
    ["Argent [1, key, 1]", argent, ["0x1", PUBLIC_KEY, "0x1"]],
    ["Argent [0, key, 0] (a guardian slot)", argent, ["0x0", PUBLIC_KEY, "0x0"]],
    ["Argent [0, key, 1, 0]", argent, ["0x0", PUBLIC_KEY, "0x1", "0x0"]],
    ["Argent [key]", argent, [PUBLIC_KEY]],
    ["Xverse [0, key, 1]", XVERSE_ARGENT_CLASS_HASH, ["0x0", PUBLIC_KEY, "0x1"]],
    ["Xverse [key]", XVERSE_ARGENT_CLASS_HASH, [PUBLIC_KEY]],
    ["OpenZeppelin 0.8.1 [key]", OLDER_OZ_CLASS_HASH, [PUBLIC_KEY]],
    ["Argent 0.3.1 [0, key, 1]", OLDER_ARGENT_CLASS_HASH, ["0x0", PUBLIC_KEY, "0x1"]],
  ];
  return cases.map(([name, classHash, calldata]) => ({
    calldata,
    classHash,
    name,
    sponsorable: isSponsorableDeployment({
      address: "0x1",
      calldata,
      class_hash: classHash,
      salt: "0x0",
      version: 1,
    }),
  }));
};

type Deployment = {
  readonly addressSalt: string;
  readonly classHash: string;
  readonly constructorCalldata: readonly string[];
  readonly contractAddress: string;
};

const computeData = (): readonly object[] => {
  const oz = accountDeployment(OZ);
  const cases: readonly [string, Deployment][] = [
    ["OpenZeppelin 3.0", oz],
    ["Argent 0.4.0", accountDeployment(ARGENT)],
    ["Xverse Argent 0.4.0", accountDeployment(XVERSE)],
    ["the address padded", { ...oz, contractAddress: pad(oz.contractAddress) }],
    ["another address", { ...oz, contractAddress: accountDeployment(ARGENT).contractAddress }],
    ["another salt", { ...oz, addressSalt: "0x1" }],
    ["an extra constructor argument", { ...oz, constructorCalldata: [PUBLIC_KEY, "0x0"] }],
  ];
  return cases.map(([name, deployment]) => {
    let answer: object;
    try {
      answer = { data: sponsoredDeploymentData(deployment) };
    } catch (error) {
      answer = { error: thrown(error) };
    }
    return { answer, deployment, name };
  });
};

const DATA: SponsoredDeploymentData = sponsoredDeploymentData(accountDeployment(OZ));
const config = { url: RELAY_URL };

const computeRequests = async (): Promise<readonly object[]> => {
  const relay = scriptedRelay({ execute: [ACCEPTED] });
  const quote = await quoteSponsoredDeploy({ config, deployment: DATA, http: relay.http });
  await submitSponsoredDeploy({ config, http: relay.http, isAuthorized: () => true, quote });
  return [
    { data: DATA, name: "quote", sent: relay.sent[0] },
    { data: DATA, name: "execute", sent: relay.sent[1] },
    { name: "networks", networks: SPONSORED_DEPLOY_NETWORKS },
  ];
};

const CLASSIFY: readonly [string, Reply][] = [
  ["a result", rpcReply({ result: { a: 1 } })],
  ["a null result", rpcReply({ result: null })],
  ["a result with status 201", rpcReply({ result: 1 }, 201)],
  ["a result with status 302", rpcReply({ result: 1 }, 302)],
  ["a result with status 404", rpcReply({ result: 1 }, 404)],
  ["a clean error", refusal("sponsorship_budget_exhausted")],
  ["a clean error with status 404", refusal("sponsored_deploy_disabled", 404)],
  ["a clean error with status 429", refusal("rate_limited", 429)],
  ["a clean error with status 499", refusal("x", 499)],
  ["a clean error with status 500", refusal("x", 500)],
  ["a clean error with status 503", refusal("x", 503)],
  ["an error with a data field", rpcReply({ error: { code: 1, data: "d", message: "m" } })],
  [
    "an error code of 1.0",
    {
      body: `{"error":{"code":1.0,"message":"m"},"id":"bramble-strk20","jsonrpc":"2.0"}`,
      status: 200,
    },
  ],
  ["an error code of 1.5", rpcReply({ error: { code: 1.5, message: "m" } })],
  ["an error code as a string", rpcReply({ error: { code: "1", message: "m" } })],
  ["an error without a code", rpcReply({ error: { message: "m" } })],
  ["an error without a message", rpcReply({ error: { code: 1 } })],
  ["an error message that is a number", rpcReply({ error: { code: 1, message: 2 } })],
  ["an error that is null", rpcReply({ error: null })],
  ["an error that is a string", rpcReply({ error: "no" })],
  ["an error beside a result", rpcReply({ error: { code: 1, message: "m" }, result: 1 })],
  ["an error beside a null result", rpcReply({ error: { code: 1, message: "m" }, result: null })],
  ["no result and no error", rpcReply({})],
  ["an extra top-level key", rpcReply({ extra: 1, result: 1 })],
  ["a numeric id", jsonReply({ id: 1, jsonrpc: "2.0", result: 1 })],
  ["another id", jsonReply({ id: "bramble", jsonrpc: "2.0", result: 1 })],
  ["no id", jsonReply({ jsonrpc: "2.0", result: 1 })],
  ["a jsonrpc of 1.0", jsonReply({ id: "bramble-strk20", jsonrpc: "1.0", result: 1 })],
  ["no jsonrpc", jsonReply({ id: "bramble-strk20", result: 1 })],
  ["a JSON array", jsonReply([1])],
  ["a body that is not JSON", { body: "<html>", status: 200 }],
  ["an empty body", { body: "", status: 200 }],
  ["status 404 with a plain body", { body: "sponsored_deploy_disabled", status: 404 }],
  [
    "the gateway's code object with status 404",
    jsonReply({ error: "sponsored_deploy_disabled" }, 404),
  ],
  ["a body one byte over the limit", { fill: 1024 * 1024 + 1, status: 200 }],
  ["the transport fails", { throws: true }],
];

const computeClassify = async (): Promise<readonly object[]> => {
  const cases: object[] = [];
  for (const [name, reply] of CLASSIFY) {
    const relay = scriptedRelay({ quote: reply });
    const answer = await postSponsoredRelay(
      relay.http,
      RELAY_URL,
      "paymaster_buildTransaction",
      {},
    );
    cases.push({ answer, name, reply });
  }
  return cases;
};

const quoteResult = (fields: Record<string, unknown>): Reply => {
  const result: Record<string, unknown> = {
    deployment: { ...DATA },
    parameters: { fee_mode: { mode: "sponsored" }, version: "0x1" },
    type: "deploy",
    ...fields,
  };
  for (const [key, value] of Object.entries(result)) if (value === undefined) delete result[key];
  return rpcReply({ result });
};
const deployment = (fields: Record<string, unknown>) => {
  const value: Record<string, unknown> = { ...DATA, ...fields };
  for (const [key, field] of Object.entries(value)) if (field === undefined) delete value[key];
  return value;
};
const mode = (fee_mode: unknown, extra: object = {}) => ({
  parameters: { fee_mode, version: "0x1", ...extra },
});
const FEE = {
  estimated_fee_in_gas_token: "0x1",
  estimated_fee_in_strk: "0x2",
  gas_token_price_in_strk: "0x3",
  suggested_max_fee_in_gas_token: "0x4",
  suggested_max_fee_in_strk: "0x5",
};

const QUOTES: readonly [string, Reply][] = [
  ["the exact echo", quoteResult({})],
  ["with sigdata null", quoteResult({ deployment: deployment({ sigdata: null }) })],
  ["with sigdata []", quoteResult({ deployment: deployment({ sigdata: [] }) })],
  ["with sigdata [0x1]", quoteResult({ deployment: deployment({ sigdata: ["0x1"] }) })],
  ["with version 0x1", quoteResult({ deployment: deployment({ version: "0x1" }) })],
  ["with version 2", quoteResult({ deployment: deployment({ version: 2 }) })],
  ['with version "1"', quoteResult({ deployment: deployment({ version: "1" }) })],
  ["without version", quoteResult({ deployment: deployment({ version: undefined }) })],
  ["the address padded", quoteResult({ deployment: deployment({ address: pad(DATA.address) }) })],
  [
    "the address upper case",
    quoteResult({
      deployment: deployment({ address: `0x${DATA.address.slice(2).toUpperCase()}` }),
    }),
  ],
  [
    "the address decimal",
    quoteResult({ deployment: deployment({ address: BigInt(DATA.address).toString() }) }),
  ],
  ["another address", quoteResult({ deployment: deployment({ address: "0x1" }) })],
  ["another class", quoteResult({ deployment: deployment({ class_hash: "0x1" }) })],
  ["another salt", quoteResult({ deployment: deployment({ salt: "0x1" }) })],
  ["the salt padded", quoteResult({ deployment: deployment({ salt: pad(DATA.salt) }) })],
  [
    "an appended argument",
    quoteResult({ deployment: deployment({ calldata: [...DATA.calldata, "0x0"] }) }),
  ],
  ["no calldata", quoteResult({ deployment: deployment({ calldata: [] }) })],
  [
    "calldata padded",
    quoteResult({ deployment: deployment({ calldata: DATA.calldata.map(pad) }) }),
  ],
  ["an extra deployment key", quoteResult({ deployment: deployment({ owner: "0x1" }) })],
  ["no deployment", quoteResult({ deployment: undefined })],
  ["type invoke", quoteResult({ type: "invoke" })],
  ["no type", quoteResult({ type: undefined })],
  ["an extra result key", quoteResult({ typed_data: {} })],
  ["a tip of normal", quoteResult(mode({ mode: "sponsored", tip: "normal" }))],
  ["a tip of fast", quoteResult(mode({ mode: "sponsored", tip: "fast" }))],
  ["mode default", quoteResult(mode({ gas_token: "0x1", mode: "default" }))],
  ["an extra fee_mode key", quoteResult(mode({ gas_token: "0x1", mode: "sponsored" }))],
  ["time_bounds null", quoteResult(mode({ mode: "sponsored" }, { time_bounds: null }))],
  [
    "time_bounds set",
    quoteResult(mode({ mode: "sponsored" }, { time_bounds: { execute_after: 1 } })),
  ],
  [
    "parameters version 0x2",
    quoteResult({ parameters: { fee_mode: { mode: "sponsored" }, version: "0x2" } }),
  ],
  ["an extra parameters key", quoteResult(mode({ mode: "sponsored" }, { extra: 1 }))],
  ["a full fee", quoteResult({ fee: FEE })],
  ["an empty fee", quoteResult({ fee: {} })],
  ["a fee with a number", quoteResult({ fee: { ...FEE, estimated_fee_in_strk: 2 } })],
  ["a fee with an upper-case felt", quoteResult({ fee: { ...FEE, estimated_fee_in_strk: "0xA" } })],
  ["a fee with an extra key", quoteResult({ fee: { ...FEE, extra: "0x1" } })],
  ["a fee of null", quoteResult({ fee: null })],
  ["a null result", rpcReply({ result: null })],
  ["a clean refusal", refusal("sponsorship_budget_exhausted", 403)],
  ["switched off", jsonReply({ error: "sponsored_deploy_disabled" }, 404)],
  ["a 5xx", LOST],
  ["the transport fails", { throws: true }],
];

const computeQuotes = async (): Promise<readonly object[]> => {
  const cases: object[] = [];
  for (const [name, reply] of QUOTES) {
    const relay = scriptedRelay({ quote: reply });
    let answer: object;
    try {
      answer = {
        quote: await quoteSponsoredDeploy({ config, deployment: DATA, http: relay.http }),
      };
    } catch (error) {
      const reason = (error as { reason?: unknown }).reason;
      answer = { error: { ...thrown(error), ...(typeof reason === "string" ? { reason } : {}) } };
    }
    cases.push({ answer, name, reply });
  }
  return cases;
};

const EXECUTES: readonly [string, Reply, boolean][] = [
  ["a hash", ACCEPTED, true],
  ["a padded hash", rpcReply({ result: { transaction_hash: pad("0x5ab") } }), true],
  ["an upper-case hash", rpcReply({ result: { transaction_hash: "0x5AB" } }), true],
  ["a zero hash", rpcReply({ result: { transaction_hash: "0x0" } }), true],
  ["a numeric hash", rpcReply({ result: { transaction_hash: 1451 } }), true],
  ["a result without a hash", rpcReply({ result: {} }), true],
  [
    "a result with an extra key",
    rpcReply({ result: { extra: 1, transaction_hash: "0x5ab" } }),
    true,
  ],
  ["a null result", rpcReply({ result: null }), true],
  ["a clean refusal", refusal("sponsored_deploy_already_attempted", 429), true],
  ["409 account_already_deployed", refusal("account_already_deployed", 409), true],
  [
    "an error beside a result",
    rpcReply({ error: { code: 1, message: "m" }, result: { transaction_hash: "0x5ab" } }),
    true,
  ],
  ["a 5xx", LOST, true],
  ["a 5xx carrying a clean error", refusal("x", 502), true],
  ["a plain 4xx", { body: "no", status: 400 }, true],
  ["the transport fails", { throws: true }, true],
  ["the wallet locked", ACCEPTED, false],
];

const computeExecutes = async (): Promise<readonly object[]> => {
  const cases: object[] = [];
  for (const [name, reply, unlocked] of EXECUTES) {
    const relay = scriptedRelay({ execute: [reply] });
    let answer: object;
    try {
      answer = await submitSponsoredDeploy({
        config,
        http: relay.http,
        isAuthorized: () => unlocked,
        quote: { deployment: DATA },
      });
    } catch (error) {
      const reason = (error as { reason?: unknown }).reason;
      answer = { error: { ...thrown(error), ...(typeof reason === "string" ? { reason } : {}) } };
    }
    cases.push({ answer, name, posted: relay.sent.length, reply, unlocked });
  }
  return cases;
};

export const computeClientBlocks = async (): Promise<
  readonly (readonly [string, readonly object[]])[]
> => [
  ["classes", computeClasses()],
  ["deployments", computeDeployments()],
  ["data", computeData()],
  [
    "wire",
    [
      ...(await computeRequests()).map((item) => ({ kind: "request", ...item })),
      ...(await computeClassify()).map((item) => ({ kind: "classify", ...item })),
      ...(await computeQuotes()).map((item) => ({ kind: "quote", ...item })),
      ...(await computeExecutes()).map((item) => ({ kind: "execute", ...item })),
    ],
  ],
];
