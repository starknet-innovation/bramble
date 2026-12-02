/**
 * Source roots whose implementation files must live in named capability folders.
 */
export const STRUCTURED_SOURCE_ROOTS: Readonly<Record<string, readonly string[]>> = {
  "apps/extension/src/background": ["index.ts"],
  "apps/terminal/src/data": ["index.ts"],
  "apps/terminal/src/protocols": ["constants.ts", "index.ts", "types.ts"],
  "apps/terminal/src/screens": [],
  "apps/terminal/src/wallet": [],
  "apps/ui-lab/src": [],
  "packages/features/portfolio/src": [],
  "packages/features/privacy/src": ["config.ts", "service.ts"],
  "packages/features/transactions/src": [],
  "packages/foundation/wallet-model/src": [],
  "packages/foundation/wallet-protocol/src": [],
  "packages/platform/starknet/src": [],
  "packages/platform/vault/src": ["encrypted-store.ts", "kms-port.ts"],
  "packages/presentation/ui-kit/src": [],
  "packages/presentation/wallet-ui/src/popup": ["actions.ts"],
  "packages/presentation/wallet-ui/src/sidepanel": ["index.ts"],
  "packages/presentation/wallet-ui/src/sidepanel/app": ["start.ts"],
};

/**
 * Workspace packages each isolated extension surface may import.
 */
export const EXTENSION_SURFACE_EDGES: Readonly<Record<string, readonly string[]>> = {
  content: ["@bramble/wallet-protocol"],
  // `@bramble/core` gives the grant tab its message catalog and language
  // matching (`core/i18n`); it is pure foundation code the Ledger packages
  // above already depend on, so no other surface's behaviour comes with it.
  "ledger-grant": [
    "@bramble/core",
    "@bramble/ledger-browser",
    "@bramble/ledger-protocol",
    "@bramble/ui-kit",
  ],
  provider: ["@bramble/wallet-protocol"],
  sandbox: [],
  sidepanel: ["@bramble/ledger-browser", "@bramble/wallet-ui"],
};

/**
 * Modules an isolated extension surface may import even though surface
 * isolation otherwise denies every import outside the surface's own folder.
 *
 * That isolation exists so one surface cannot pull another's behaviour into its
 * bundle — a content script must never reach side-panel code. It is not meant
 * to force each surface to re-derive how the browser API object is found, which
 * is a single expression with one correct answer per browser; three private
 * copies is precisely the drift this repository keeps failing on. The entry
 * below is therefore behaviour-free by construction, and this list stays a
 * named allowance rather than becoming a shared-utilities folder.
 */
export const SHARED_SURFACE_MODULES = new Set(["apps/extension/src/extension-api.ts"]);

/**
 * Audited development-only source that may depend on development packages.
 */
export const DEVELOPMENT_SOURCE_FILES = new Set(["apps/terminal/src/data/extended/dev-bridge.ts"]);

/**
 * Exact computed module-load allowances required by build and test adapters.
 */
export const NON_LITERAL_MODULE_LOADS = new Map<string, number>([
  ["packages/presentation/wallet-ui/tests/support/groups-harness.ts", 1],
  ["scripts/check-privacy-sdk.ts", 1],
  // The mobile privacy fixture drives the extension's service over the same vendored bundle.
  ["scripts/mobile-privacy-wire.ts", 1],
  // The STRK20 port fixtures (wallet-core #182) load the pinned SDK's sources and bundle the same way:
  // its `sdk/src` modules, its own `starknet`, and a private copy of the bundle for the job harness.
  ["scripts/mobile-strk20-batches-invoke.ts", 1],
  ["scripts/mobile-strk20-batches.ts", 1],
  ["scripts/mobile-strk20-jobs.ts", 1],
  ["scripts/mobile-strk20-primitives.ts", 3],
  ["scripts/mobile-strk20-shadow.ts", 1],
  // Cache-busting query so the provider runs again under this test's stand-ins.
  ["tests/conformance/inpage-provider-version.test.ts", 1],
  ["tests/conformance/inpage-wallet-discovery.test.ts", 1],
]);

/**
 * Generated or external directories excluded from workspace source analysis.
 *
 * `.playwright-cli` holds the browser-trace cache a local Playwright session
 * writes; it is git-ignored, is already skipped by the file-standards and lint
 * gates, and its captured page scripts are not workspace source. Scanning it
 * made this gate fail on any machine that had ever driven the browser locally.
 * `.dev-profile` is the same story for `bun run dev:session`: a git-ignored
 * Chrome profile full of caches and singleton symlinks, never workspace source,
 * and `.mainnet-multisig-e2e` holds two such profiles for the multisig round.
 */
export const EXCLUDED_DIRECTORIES = new Set([
  ".dev-profile",
  ".mainnet-multisig-e2e",
  ".git",
  ".playwright-cli",
  "artifacts",
  "dist",
  "dist-firefox",
  "node_modules",
  "output",
  "playwright-report",
  "storybook-static",
  "target",
  "test-results",
  "vendor",
]);

/** Whether a dependency spec pins one exact version (or the workspace itself). */
export const isExactVersion = (version: string): boolean =>
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) || version === "workspace:*";
