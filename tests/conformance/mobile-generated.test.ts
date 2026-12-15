/**
 * The mobile wallet reuses the extension's design system and network catalog
 * rather than restating them. These tests fail when a committed mobile copy drifts from its
 * TypeScript source: re-run `bun run mobile:assets` (tokens, networks, brand mark) or
 * `bun run mobile:parity` (derivation vectors) and commit the result.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { readMobileAssetSources, renderMobileAssets } from "../../scripts/mobile-assets";
import { mobilePrivacyRoutes } from "../../scripts/mobile-assets/privacy";
import { MOBILE_PROVIDER_PATH } from "../../scripts/mobile-assets/provider";
import {
  BLUETOOTH_USAGE,
  FACE_ID_USAGE,
  SECURITY_POLICY,
} from "../../scripts/mobile-assets/security-copy";
import {
  computeParityAccounts,
  computeUiParity,
  PARITY_FIXTURE_PATH,
  PARITY_MESSAGE_HASH,
  PARITY_MNEMONIC,
  sealedIsCurrent,
} from "../../scripts/mobile-parity";
import {
  PRIVACY_COPY_KOTLIN_PATH,
  PRIVACY_COPY_SWIFT_PATH,
  PRIVACY_MOBILE_ONLY,
  renderPrivacyCopy,
} from "../../scripts/mobile-privacy-copy";
import { computePrivacyFixture, PRIVACY_FIXTURE_PATHS } from "../../scripts/mobile-privacy-fixture";
import { computeRegistration } from "../../scripts/mobile-privacy-registration";
import { computeViewingKeys, PRIVACY_SDK_BUNDLE } from "../../scripts/mobile-privacy-wire";
import {
  renderSendCopy,
  SEND_COPY_KOTLIN_PATH,
  SEND_COPY_SWIFT_PATH,
} from "../../scripts/mobile-send-copy";
import { renderStrk20Activity, STRK20_ACTIVITY_PATH } from "../../scripts/mobile-strk20-activity";
import { renderStrk20Invoke, STRK20_INVOKE_PATH } from "../../scripts/mobile-strk20-invoke";
import { renderStrk20Jobs, STRK20_JOBS_PATH } from "../../scripts/mobile-strk20-jobs";
import { renderStrk20Multisig, STRK20_MULTISIG_PATH } from "../../scripts/mobile-strk20-multisig";
import {
  computeStrk20Primitives,
  STRK20_PRIMITIVES_PATH,
} from "../../scripts/mobile-strk20-primitives";
import { renderStrk20Relay, STRK20_RELAY_PATH } from "../../scripts/mobile-strk20-relay";
import { computeStrk20Shadow, STRK20_SHADOW_PATH } from "../../scripts/mobile-strk20-shadow";
import {
  renderStrk20ShadowOps,
  STRK20_SHADOW_OPS_PATH,
} from "../../scripts/mobile-strk20-shadow-ops";
import {
  renderStrk20TypedRelay,
  STRK20_TYPED_RELAY_PATH,
} from "../../scripts/mobile-strk20-typed-relay";
import {
  computeTransactionFixture,
  splitTransactionFixture,
} from "../../scripts/mobile-transactions-fixture";

describe("mobile generated sources", async () => {
  for (const [path, expected] of renderMobileAssets(await readMobileAssetSources())) {
    test(`${path} matches its TypeScript source`, async () => {
      expect(await readFile(path, "utf8")).toBe(expected);
    });
  }
  test(`${MOBILE_PROVIDER_PATH} is the extension's in-page provider behind the mobile bridge`, async () => {
    const render = Bun.spawnSync(["bun", "scripts/mobile-assets/provider.ts"]);
    expect(render.exitCode).toBe(0);
    expect(await readFile(MOBILE_PROVIDER_PATH, "utf8")).toBe(render.stdout.toString());
  }, 30_000);
});

describe("mobile core parity", () => {
  test("the committed fixture is what the extension derives today", async () => {
    const fixture = JSON.parse(await readFile(PARITY_FIXTURE_PATH, "utf8")) as {
      readonly accounts: unknown;
      readonly messageHash: string;
      readonly mnemonic: string;
      readonly ui: unknown;
    };
    expect(fixture.mnemonic).toBe(PARITY_MNEMONIC);
    expect(fixture.messageHash).toBe(PARITY_MESSAGE_HASH);
    expect(fixture.accounts).toEqual(await computeParityAccounts());
    expect(fixture.ui).toEqual(JSON.parse(JSON.stringify(computeUiParity())));
  });

  test("every committed envelope is one the extension seals and opens today", async () => {
    // The generator keeps a committed envelope instead of re-sealing it (fresh salt and IV would
    // churn the file), so this is what holds it to the extension: current version and KDF, and
    // the extension's own `decryptJson` opens it to the recorded plaintext.
    const fixture = JSON.parse(await readFile(PARITY_FIXTURE_PATH, "utf8")) as Record<
      "dekSlot" | "envelope",
      {
        readonly password: string;
        readonly plaintext: unknown;
        readonly scope: string;
        readonly sealed: unknown;
      }
    >;
    for (const key of ["dekSlot", "envelope"] as const) {
      const { password, plaintext, scope, sealed } = fixture[key];
      expect(await sealedIsCurrent(sealed, plaintext, password, scope)).toBe(true);
      expect(await sealedIsCurrent(sealed, plaintext, `${password}-wrong`, scope)).toBe(false);
    }
  });

  test("the committed transaction fixture is what the extension's send path does today", async () => {
    const parts = splitTransactionFixture(await computeTransactionFixture());
    for (const [path, part] of parts) {
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(part);
    }
    // The capture harness must have seen the extension's full write path, not a short-circuit.
    const wire = [...parts.values()][0] as {
      readonly scenarios: readonly { readonly submit: readonly string[] }[];
    };
    const methods = wire.scenarios.flatMap((scenario) =>
      scenario.submit.map((call) => (JSON.parse(call) as { readonly method: string }).method),
    );
    for (const method of [
      "starknet_chainId",
      "starknet_getClassHashAt",
      "starknet_getNonce",
      "starknet_estimateFee",
      "starknet_addDeployAccountTransaction",
      "starknet_getTransactionStatus",
      "starknet_addInvokeTransaction",
    ]) {
      expect(methods).toContain(method);
    }
  });

  test("the Send copy tables are rendered from the committed fixture", async () => {
    const { copy } = JSON.parse(
      await readFile("mobile/core/tests/fixtures/extension-transactions-copy.json", "utf8"),
    ) as { readonly copy: Record<string, unknown> };
    const rendered = renderSendCopy(copy);
    expect(await readFile(SEND_COPY_SWIFT_PATH, "utf8")).toBe(rendered.swift);
    expect(await readFile(SEND_COPY_KOTLIN_PATH, "utf8")).toBe(rendered.kotlin);
  });

  test("a review screen that gains a line is refused", async () => {
    const { copy } = JSON.parse(
      await readFile("mobile/core/tests/fixtures/extension-transactions-copy.json", "utf8"),
    ) as { readonly copy: Record<string, unknown> };
    const screens = copy["screens"] as Record<string, unknown>;
    const review = screens["review"] as Record<string, unknown>;
    const summary = review["summary"] as readonly string[];
    // One inserted line shifts every later position. The shifted strings are still strings, so
    // only the position guard can catch them.
    const shifted = {
      ...copy,
      screens: {
        ...screens,
        review: { ...review, summary: ["Inserted line", ...summary] },
      },
    };
    expect(() => renderSendCopy(shifted)).toThrow(/shifted screen position/);
  });

  // The extension stays on its own Krusty release until it adopts the shared core, so the two
  // pins are no longer compared; the parity fixtures hold the releases to the same output, except
  // Ready keys for the ~0.4% of phrases whose Ethereum key starts with a zero byte (Krusty 3.x drops
  // it as Argent X does; the extension's 0.11 keeps it; no fixture has one).
  // Mobile's core is wallet-core's `bramble-core` (mobile/core is a shell over it, pinned by tag),
  // which names Krusty nowhere (its tests/privacy_key_boundary.rs):
  // Krusty comes only through `starknet-wallet-core`. So the lockfile must resolve one copy of each
  // Krusty crate (common may trail: krusty-kms 3.1.0 takes krusty-kms-common 3.0.0), as
  // wallet-core's dependency and neither the core's nor the shell's; mobile/core/tests/core_info.rs
  // holds what `core_info()` reports to the krusty-kms version.
  test("the Rust core links one Krusty release, the shared core's", async () => {
    const cargo = await readFile("mobile/core/Cargo.toml", "utf8");
    expect(cargo).not.toMatch(/^krusty-kms(-common)?\s*=/m);
    const lock = await readFile("mobile/core/Cargo.lock", "utf8");
    const resolved = (name: string) =>
      [...lock.matchAll(new RegExp(`^name = "${name}"\nversion = "([^"]+)"`, "gm"))].map(
        (match) => match[1],
      );
    expect(resolved("krusty-kms")).toHaveLength(1);
    expect(resolved("krusty-kms-common")).toHaveLength(1);
    const entry = (name: string) =>
      lock.split("[[package]]").find((block) => block.includes(`\nname = "${name}"\n`)) ?? "";
    for (const krusty of ["krusty-kms", "krusty-kms-common"]) {
      expect(entry("starknet-wallet-core")).toContain(` "${krusty}",`);
      expect(entry("bramble-core")).not.toContain(` "${krusty}`);
      expect(entry("bramble-mobile-core")).not.toContain(` "${krusty}`);
    }
    expect(entry("bramble-mobile-core")).toContain(` "bramble-core",`);
  });
});

describe("mobile vault security", () => {
  test("the idle lock and KDF policy are the extension's own values", () => {
    expect(SECURITY_POLICY.idleLockMs).toBe(30 * 60 * 1000);
    expect(SECURITY_POLICY.kdfIterations).toBe(600_000);
  });

  test("the iOS Face ID usage string is the generated copy", async () => {
    const spec = await readFile("mobile/ios/project.yml", "utf8");
    expect(spec).toContain(`INFOPLIST_KEY_NSFaceIDUsageDescription: "${FACE_ID_USAGE}"`);
  });

  test("the iOS Bluetooth usage string is the generated copy", async () => {
    const spec = await readFile("mobile/ios/project.yml", "utf8");
    expect(spec).toContain(`INFOPLIST_KEY_NSBluetoothAlwaysUsageDescription: "${BLUETOOTH_USAGE}"`);
  });

  test("the parity fixture carries an extension-sealed DEK slot", async () => {
    const fixture = JSON.parse(await readFile(PARITY_FIXTURE_PATH, "utf8")) as {
      readonly dekSlot: { readonly scope: string; readonly sealed: { readonly scope: string } };
    };
    expect(fixture.dekSlot.scope).toBe("bramble.mobile.dek.v1");
    expect(fixture.dekSlot.sealed.scope).toBe(fixture.dekSlot.scope);
  });
});

describe("mobile privacy parity", () => {
  // The capture drives the vendored privacy SDK, which only the full pipeline builds (ci.yml
  // fast-checks runs without vendored artifacts). release-validation vendors it and runs this.
  test.skipIf(!existsSync(PRIVACY_SDK_BUNDLE))(
    "the committed privacy fixture is what the extension's privacy path does today",
    async () => {
      for (const [path, part] of await computePrivacyFixture()) {
        expect(JSON.parse(await readFile(path, "utf8"))).toEqual(part);
      }
    },
  );

  // Unlike the capture above, the registration table reads the pool key through a stubbed `fetch`
  // and needs no vendored SDK, so it runs in every gate.
  test("the committed registration rows are what the extension's registration check does today", async () => {
    const rules = JSON.parse(await readFile(PRIVACY_FIXTURE_PATHS.rules, "utf8")) as {
      readonly registration: Record<string, unknown>;
    };
    const registration = await computeRegistration((await computeViewingKeys()).accounts);
    const rows = (values: readonly unknown[]): string[] => values.map((v) => JSON.stringify(v));
    expect(rules.registration).toEqual(
      JSON.parse(
        JSON.stringify({
          address: registration.address,
          blocks: rows(registration.blocks),
          foreign: rows(registration.foreign),
          texts: registration.texts,
        }),
      ),
    );
  });

  test.skipIf(!existsSync(PRIVACY_SDK_BUNDLE))(
    "the committed STRK20 primitives are what the pinned SDK computes",
    async () => {
      const committed = JSON.parse(await readFile(STRK20_PRIMITIVES_PATH, "utf8"));
      expect(committed).toEqual(await computeStrk20Primitives());
    },
    60_000,
  );

  test.skipIf(!existsSync(PRIVACY_SDK_BUNDLE))(
    "the committed STRK20 shadow-account vectors are what the pinned SDK computes",
    async () => {
      const committed = JSON.parse(await readFile(STRK20_SHADOW_PATH, "utf8"));
      expect(committed).toEqual(await computeStrk20Shadow());
    },
    60_000,
  );

  // The Shadow accounts view's balance read and sweep (#443), through the background router.
  test.skipIf(!existsSync(PRIVACY_SDK_BUNDLE))(
    "the committed STRK20 shadow-account reads and sweeps are what the extension does today",
    async () => {
      expect(await readFile(STRK20_SHADOW_OPS_PATH, "utf8")).toBe(await renderStrk20ShadowOps());
    },
    60_000,
  );

  test.skipIf(!existsSync(PRIVACY_SDK_BUNDLE))(
    "the committed STRK20 job transcripts are what the extension's proof path does today",
    async () => {
      expect(await readFile(STRK20_JOBS_PATH, "utf8")).toBe(await renderStrk20Jobs());
    },
    120_000,
  );

  test("the committed STRK20 proof-bearing invoke vectors are what the extension sends today", async () => {
    expect(await readFile(STRK20_INVOKE_PATH, "utf8")).toBe(await renderStrk20Invoke());
  }, 60_000);

  test("the committed STRK20 relay vectors are what the extension sends today", async () => {
    expect(await readFile(STRK20_RELAY_PATH, "utf8")).toBe(await renderStrk20Relay());
  });

  test("the committed STRK20 activity rows are what the extension's background records today", async () => {
    expect(await readFile(STRK20_ACTIVITY_PATH, "utf8")).toBe(await renderStrk20Activity());
  });

  test("the committed STRK20 multisig relay rounds are what the extension's background does today", async () => {
    expect(await readFile(STRK20_MULTISIG_PATH, "utf8")).toBe(await renderStrk20Multisig());
  }, 120_000);

  test("the committed STRK20 typed-data relay rounds are what the extension does today", async () => {
    expect(await readFile(STRK20_TYPED_RELAY_PATH, "utf8")).toBe(await renderStrk20TypedRelay());
  }, 120_000);

  test("the privacy copy tables are rendered from the committed fixture", async () => {
    const { copy } = JSON.parse(await readFile(PRIVACY_FIXTURE_PATHS.copy, "utf8")) as {
      readonly copy: Parameters<typeof renderPrivacyCopy>[0];
    };
    expect(copy.mobileOnly).toEqual(PRIVACY_MOBILE_ONLY);
    const rendered = renderPrivacyCopy(copy);
    expect(await readFile(PRIVACY_COPY_SWIFT_PATH, "utf8")).toBe(rendered.swift);
    expect(await readFile(PRIVACY_COPY_KOTLIN_PATH, "utf8")).toBe(rendered.kotlin);
  });

  // The mobile core has no OHTTP client: a network whose routing turns OHTTP on must never be
  // rendered with a URL the core could post the viewing key to in plaintext (docs/privacy.md §1.1).
  test("an OHTTP network gets no mobile routing", () => {
    const base = {
      discoveryUrl: "https://discovery.example",
      poolAddress: "0x1",
      proverUrl: "https://prover.example",
      paymaster: { url: "https://paymaster.example", feeToken: "0x2" },
    };
    expect(mobilePrivacyRoutes({ SN_MAIN: { ...base, ohttpEnabled: true } })).toEqual([
      { id: "SN_MAIN", ohttp: true },
    ]);
    expect(
      mobilePrivacyRoutes({ SN_MAIN: { ...base, ohttpRelayUrl: "https://relay.example" } }),
    ).toEqual([{ id: "SN_MAIN", ohttp: true }]);
    expect(mobilePrivacyRoutes({ SN_MAIN: { ...base, ohttpEnabled: false } })).toEqual([
      {
        discoveryUrl: base.discoveryUrl,
        id: "SN_MAIN",
        ohttp: false,
        paymaster: { feeAsset: base.paymaster.feeToken, url: base.paymaster.url },
        poolAddress: "0x1",
      },
    ]);
  });
});
