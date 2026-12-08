/** Records the extension's private-relay codecs against a scripted paymaster. No network. */
import { DEFAULT_STRK20_NETWORKS } from "@bramble/privacy/config";
import { buildStrk20PaymasterPlan, submitStrk20PaymasterPlan } from "@bramble/privacy/paymaster";
import { relayClaimSlots } from "@bramble/privacy/relay-claim-slots";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";

/** The relay transcript replayed by wallet-core. */
export const STRK20_RELAY_PATH = "mobile/core/tests/fixtures/extension-strk20-relay.jsonl";

const ACCOUNT = "0x1234";
const RECIPIENT = "0x123";
const FEE_RECIPIENT = "0x789";
const SLOT = "0x345";
const POOL_FEE = 42n;
const TX_HASH = "0xabc";

/** Records both single-signer, no-approval paymaster requests and the journal's ABI slot read. */
export const renderStrk20Relay = async (): Promise<string> => {
  const route = DEFAULT_STRK20_NETWORKS.SN_MAIN;
  if (!route?.paymaster) throw new Error("Mainnet STRK20 paymaster is missing");
  const { feeToken, url } = route.paymaster;
  const token = `0x${BigInt(feeToken).toString(16)}`;
  const fee = {
    amount: "0x2a",
    recipient: FEE_RECIPIENT,
    token,
    type: "withdraw",
  } as const;
  const rows = [];
  for (const kind of ["transfer", "withdraw"] as const) {
    const action = { amount: "0x5", recipient: RECIPIENT, token, type: kind };
    // Mocked proof output from the pool's ServerAction ABI with screening None.
    const userWithdrawal = kind === "withdraw" ? ["0x3", RECIPIENT, token, action.amount] : [];
    const serverActions = [
      kind === "withdraw" ? "0x3" : "0x2",
      "0x0",
      SLOT,
      "0x1",
      "0x1",
      "0x3",
      fee.recipient,
      fee.token,
      fee.amount,
      ...userWithdrawal,
    ];
    const calldata = [...serverActions, "0x1"];
    const proof = {
      data: "cHJvb2Y=",
      output: ["0x55", ...serverActions],
      proof_facts: ["0x1"],
    };
    const calls: { body: unknown; reply: unknown }[] = [];
    const http = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (String(input) !== url || typeof init?.body !== "string") {
        throw new Error("Unexpected paymaster request");
      }
      const body = JSON.parse(init.body) as {
        id: string;
        method: string;
        params: { parameters: unknown };
      };
      const reply = {
        id: body.id,
        jsonrpc: "2.0",
        result:
          body.method === "paymaster_buildTransaction"
            ? {
                type: "apply_action",
                parameters: body.params.parameters,
                fee: {
                  estimated_fee_in_strk: "0x1",
                  gas_token_price_in_strk: "0x2",
                  suggested_max_fee_in_strk: "0x3",
                },
                fee_action: fee,
              }
            : { transaction_hash: TX_HASH },
      };
      calls.push({ body, reply });
      return Response.json(reply);
    };
    const plan = await buildStrk20PaymasterPlan({
      accountAddress: ACCOUNT,
      approveCalls: [],
      chainId: STARKNET_NETWORKS.SN_MAIN.chainId,
      config: route.paymaster,
      feeBound: { amount: POOL_FEE, kind: "exact" },
      http,
      nowSeconds: 1_800_000_000,
      poolAddress: route.poolAddress,
    });
    const submitted = await submitStrk20PaymasterPlan({
      accountAddress: ACCOUNT,
      call: { entrypoint: "apply_actions", contractAddress: route.poolAddress, calldata },
      config: route.paymaster,
      http,
      isAuthorized: () => true,
      nowSeconds: 1_800_000_000,
      plan,
      proof,
      signTypedData: () => Promise.reject(new Error("Unexpected typed data")),
    });
    const claimSlots = relayClaimSlots(calldata);
    if (!claimSlots || calls.length !== 2) throw new Error("Missing relay transcript");
    rows.push({
      account: ACCOUNT,
      actions: [action, plan.feeAction],
      calls,
      claimSlots,
      kind,
      pool: route.poolAddress,
      proof,
      submitted,
    });
  }
  return `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
};
