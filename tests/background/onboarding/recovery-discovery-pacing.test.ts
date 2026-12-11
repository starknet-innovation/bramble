/**
 * Recovery discovery paces its reads (issue 1126): at each index the plain
 * shapes are read first and the protected addresses only once they have all
 * answered, so a scan never bursts both sets at a rate-limited node. Every
 * protected address is still read, the previous Sepolia class included.
 */
import { expect, test } from "bun:test";
import { createPreferencesStore } from "@bramble/settings/preferences";
import { createMemoryStore } from "@bramble/store/kv";
import type { AccountDerivationInput } from "@bramble/vault/accounts";
import { OPENZEPPELIN_ACCOUNT_CLASS_HASH } from "@bramble/wallet-model/accounts";
import { canonicalFelt } from "@bramble/wallet-model/networks";
import { handleOnboardingOps } from "../../../apps/extension/src/background/onboarding/onboarding-ops";
import { createRecoveryDiscoveryCache } from "../../../apps/extension/src/background/onboarding/recovery-cache";
import { createActiveStateCoordinator } from "../../../apps/extension/src/background/runtime/runtime-state";
import { createUnlockSession } from "../../../apps/extension/src/background/runtime/session";
import { walletStub } from "../../support/key-boundary-collaborators";
import { offlineDiscoveryRpc } from "../../support/recovery-accounts";

const ozAt = (address: string, accountIndex: number) =>
  ({
    accountContractType: "openzeppelin",
    address,
    classHash: canonicalFelt(OPENZEPPELIN_ACCOUNT_CLASS_HASH) ?? "",
    derivation: { accountIndex, addressIndex: 0, kind: "starknet-bip44" },
    id: `SN_SEPOLIA:${address}`,
    networkId: "SN_SEPOLIA",
    publicKeyX: "0x4",
    publicKeyY: "0x5",
  }) as const;

// One protected address per index, scheme and class version.
const protectedAddress = (accountIndex: number, scheme: number, legacy: boolean): string =>
  `0x${(0xf000 + accountIndex * 8 + scheme * 2 + (legacy ? 1 : 0)).toString(16)}`;

test("reads the protected addresses only after the plain shapes at the same index", async () => {
  let plainInFlight = 0;
  let plainReads = 0;
  const overlaps: string[] = [];
  const protectedReads: string[] = [];
  let shape = 0;
  const wallet = {
    ...walletStub,
    async previewAccount(input: AccountDerivationInput) {
      shape += 1;
      return ozAt(`0x${(0x1000 + shape).toString(16)}`, input.accountIndex ?? 0);
    },
    async previewPqAccount(input: {
      readonly accountIndex: number;
      readonly legacySepolia?: true;
      readonly scheme: number;
    }) {
      const legacy = input.legacySepolia ?? false;
      const address = protectedAddress(input.accountIndex, input.scheme, legacy);
      return { account: ozAt(address, input.accountIndex), publicKey: ["0x1"] };
    },
  };
  const deps = {
    activeStateCoordinator: createActiveStateCoordinator(),
    preferencesStore: createPreferencesStore({ store: createMemoryStore() }),
    recoveryDiscovery: createRecoveryDiscoveryCache(),
    runtimeRpc: {
      ...offlineDiscoveryRpc,
      async getDeploymentStatus({ accountAddress }: { readonly accountAddress: string }) {
        if (BigInt(accountAddress) >= 0xf000n) {
          protectedReads.push(accountAddress);
          if (plainInFlight > 0) overlaps.push(accountAddress);
          return false;
        }
        plainReads += 1;
        plainInFlight += 1;
        await new Promise((resolve) => setTimeout(resolve, 1));
        plainInFlight -= 1;
        return false;
      },
    },
    session: createUnlockSession(),
    wallet,
  };
  const message = {
    mnemonic: "habit hope tip crystal because grunt nation idea electric witness alert like",
    networkId: "SN_SEPOLIA",
    type: "wallet.discoverRecoveryAccounts",
  };

  const first = await handleOnboardingOps(deps, message.type, message);
  expect(first).toMatchObject({ ok: true });
  const scanned = (first as { readonly nextIndex: number }).nextIndex;
  expect(overlaps).toEqual([]);
  // Not vacuous: plain reads ran, and every protected address at every
  // scanned index was read, both schemes on both Sepolia classes.
  expect(plainReads).toBeGreaterThan(0);
  expect(scanned).toBeGreaterThan(0);
  const expected = Array.from({ length: scanned }, (_, index) =>
    [1, 2].flatMap((scheme) =>
      [false, true].map((legacy) => protectedAddress(index, scheme, legacy)),
    ),
  ).flat();
  expect(protectedReads.sort()).toEqual(expected.sort());
});
