/**
 * Writes the extension-parity fixture the mobile Rust core is tested against: derivation vectors
 * from the extension's real Krusty path, plus one vault envelope sealed by the extension's own
 * `encryptJson`, so the core proves it can open what the extension writes. Re-run after bumping
 * Krusty in `package.json` or moving mobile's wallet-core pin (`mobile/core/Cargo.toml`): `bun run mobile:parity`.
 *
 * Sealing draws a fresh salt, IV and commit, so re-sealing on every run would rewrite the fixture
 * with no change in meaning. A committed envelope is therefore kept when it is still one the
 * extension writes today (`sealedIsCurrent`: current version and KDF, and `decryptJson` opens it
 * to the expected plaintext), and re-sealed only when it is not. Re-running leaves no diff.
 */
import { readFile, writeFile } from "node:fs/promises";
import { encryptJson } from "@bramble/vault/encrypted-store";
import { writeNostrCoordinationParity } from "./mobile-assets/write-nostr-coordination-parity";
import { writeNostrMultisigParity } from "./mobile-assets/write-nostr-multisig-parity";
import { computeMultisigTransactionFixture } from "./mobile-multisig-refusals";
import {
  computeParityAccounts,
  computeUiParity,
  PARITY_FIXTURE_PATH,
  PARITY_MESSAGE_HASH,
  PARITY_MNEMONIC,
  sealedIsCurrent,
} from "./mobile-parity";
import {
  ACCOUNT_RECOVERY_FIXTURE_PATH,
  renderAccountRecoveryParity,
} from "./mobile-parity-account-recovery";
import { ACCOUNTS_PARITY_FIXTURE_PATHS, computeAccountParity } from "./mobile-parity-accounts";
import { ACTIVITY_PARITY_FIXTURE_PATH, renderActivityParity } from "./mobile-parity-activity";
import {
  ACTIVITY_BACKFILL_PARITY_FIXTURE_PATH,
  renderActivityBackfillParity,
} from "./mobile-parity-activity-backfill";
import {
  ACTIVITY_FEED_FIXTURE_PATH,
  renderActivityFeedParity,
} from "./mobile-parity-activity-feed";
import {
  ACTIVITY_UPKEEP_PARITY_FIXTURE_PATH,
  renderActivityUpkeepParity,
} from "./mobile-parity-activity-upkeep";
import {
  ADDRESS_IMPORT_PARITY_FIXTURE_PATH,
  renderAddressImportParity,
} from "./mobile-parity-address-import";
import { ALLOWANCES_PARITY_FIXTURE_PATH, renderAllowancesParity } from "./mobile-parity-allowances";
import { CALLS_PARITY_FIXTURE_PATH, renderCallsParity } from "./mobile-parity-calls";
import { DAPP_PARITY_FIXTURE_PATH, renderDappParity } from "./mobile-parity-dapp";
import { FLAGS_PARITY_FIXTURE_PATH, renderFlagsParity } from "./mobile-parity-flags/index";
import { GASLESS_PARITY_FIXTURE_PATH, renderGaslessParity } from "./mobile-parity-gasless";
import {
  GASLESS_CHARGED_PARITY_FIXTURE_PATH,
  renderGaslessChargedParity,
} from "./mobile-parity-gasless-charged";
import {
  GATEWAY_REFUSAL_PARITY_FIXTURE_PATH,
  renderGatewayRefusalParity,
} from "./mobile-parity-gateway-refusal";
import {
  MULTISIG_IMPORT_FIXTURE_PATH,
  renderMultisigImportParity,
} from "./mobile-parity-multisig-import";
import {
  MULTISIG_REFRESH_FIXTURE_PATH,
  renderMultisigRefreshParity,
} from "./mobile-parity-multisig-refresh";
import { NFTS_PARITY_FIXTURE_PATH, renderNftsParity } from "./mobile-parity-nfts";
import {
  NODE_REJECTION_PARITY_FIXTURE_PATH,
  renderNodeRejectionParity,
} from "./mobile-parity-node-rejection";
import {
  OWN_ACCOUNTS_PARITY_FIXTURE_PATH,
  renderOwnAccountsParity,
} from "./mobile-parity-own-accounts";
import { PORTFOLIO_PARITY_FIXTURE_PATH, renderPortfolioParity } from "./mobile-parity-portfolio";
import { PQ_SIGNING_PARITY_FIXTURE_PATH, renderPqSigningParity } from "./mobile-parity-pq-signing";
import {
  RELAY_SIGNATURES_PARITY_FIXTURE_PATH,
  renderRelaySignaturesParity,
} from "./mobile-parity-relay-signatures";
import { ACCOUNTS_SCAN_FIXTURE_PATHS, computeScanParity } from "./mobile-parity-scan";
import { renderSettingsParity, SETTINGS_PARITY_FIXTURE_PATH } from "./mobile-parity-settings";
import {
  renderSponsoredDeployParity,
  SPONSORED_DEPLOY_PARITY_FIXTURE_PATH,
} from "./mobile-parity-sponsored-deploy";
import { renderStakingParity, STAKING_PARITY_FIXTURE_PATH } from "./mobile-parity-staking";
import { renderStarkNameParity, STARK_NAME_PARITY_FIXTURE_PATH } from "./mobile-parity-stark-name";
import { renderSwapParity, SWAP_PARITY_FIXTURE_PATH } from "./mobile-parity-swap";
import {
  renderTokensUpkeepParity,
  TOKENS_UPKEEP_PARITY_FIXTURE_PATH,
} from "./mobile-parity-tokens-upkeep";
import {
  computeImportedVaultParity,
  computeVaultParity,
  VAULT_IMPORTED_FIXTURE_PATH,
  VAULT_PARITY_FIXTURE_PATH,
} from "./mobile-parity-vault";
import {
  computeFullV13VaultParity,
  computePqVaultParity,
  computeV15VaultParity,
  computeVaultMigrationParity,
  VAULT_FULL_FIXTURE_PATHS,
} from "./mobile-parity-vault-full";
import {
  renderStrk20RequestsParity,
  STRK20_REQUESTS_PARITY_FIXTURE_PATH,
} from "./mobile-strk20-requests";

const envelopePassword = "parity-vector-password";
const envelopeScope = "bramble.parity";
const envelopePlaintext = { hello: "bramble", n: 7 };
// The mobile vault's passphrase slot is this envelope around `{ dek }` (mobile/docs/vault-security.md
// §3.1); sealing one here proves the Rust core opens the extension's own bytes for it.
const dekSlotPassword = "parity-dek-slot-password";
const dekSlotScope = "bramble.mobile.dek.v1";
const dekSlotPlaintext = { dek: Buffer.alloc(32, 0x5a).toString("base64") };

type Sealed = Awaited<ReturnType<typeof encryptJson>>;

const committed = await readFile(PARITY_FIXTURE_PATH, "utf8")
  .then((text) => JSON.parse(text) as Record<string, { readonly sealed?: unknown } | undefined>)
  .catch(() => ({}) as Record<string, { readonly sealed?: unknown } | undefined>);

/** The committed envelope under `key` when the extension still opens it as-is, else a new seal. */
const keepOrSeal = async (
  key: "dekSlot" | "envelope",
  plaintext: { readonly [name: string]: string | number },
  password: string,
  scope: string,
): Promise<Sealed> => {
  const existing = committed[key]?.sealed;
  if (await sealedIsCurrent(existing, plaintext, password, scope)) return existing as Sealed;
  return encryptJson(plaintext, password, scope);
};

const fixture = {
  accounts: await computeParityAccounts(),
  dekSlot: {
    password: dekSlotPassword,
    plaintext: dekSlotPlaintext,
    scope: dekSlotScope,
    sealed: await keepOrSeal("dekSlot", dekSlotPlaintext, dekSlotPassword, dekSlotScope),
  },
  envelope: {
    password: envelopePassword,
    plaintext: envelopePlaintext,
    scope: envelopeScope,
    sealed: await keepOrSeal("envelope", envelopePlaintext, envelopePassword, envelopeScope),
  },
  messageHash: PARITY_MESSAGE_HASH,
  mnemonic: PARITY_MNEMONIC,
  ui: computeUiParity(),
};

await writeFile(PARITY_FIXTURE_PATH, `${JSON.stringify(fixture, null, 2)}\n`);
console.log(`wrote ${PARITY_FIXTURE_PATH}`);

const accounts = await computeAccountParity();
for (const part of ["familiesMainnet", "familiesSepolia", "recovery", "rules"] as const) {
  const path = ACCOUNTS_PARITY_FIXTURE_PATHS[part];
  await writeFile(path, `${JSON.stringify(accounts[part], null, 2)}\n`);
  console.log(`wrote ${path}`);
}
const scan = await computeScanParity();
for (const part of ["scan", "signing"] as const) {
  const path = ACCOUNTS_SCAN_FIXTURE_PATHS[part];
  await writeFile(path, `${JSON.stringify(scan[part], null, 2)}\n`);
  console.log(`wrote ${path}`);
}
// Biome owns JSON style in this repository; the drift test compares the fixtures as parsed data.
const scanPaths = Object.values(ACCOUNTS_SCAN_FIXTURE_PATHS);
if (Bun.spawnSync(["bunx", "biome", "format", "--write", ...scanPaths]).exitCode !== 0) {
  throw new Error("biome could not format the recovery-scan fixtures");
}

/** The committed vault seal, or `undefined` only when the fixture file is missing. */
const readCommittedVaultSeal = async (path: string): Promise<unknown> => {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  return (JSON.parse(text) as { readonly sealed?: unknown }).sealed;
};

// The v13 vault keeps its committed seal when the extension still opens it to the same payload.
// So do the imported-key vault (P3), the full vault at 13 and 15 (G7b) and the post-quantum one.
for (const [path, compute] of [
  [VAULT_PARITY_FIXTURE_PATH, computeVaultParity],
  [VAULT_IMPORTED_FIXTURE_PATH, computeImportedVaultParity],
  [VAULT_FULL_FIXTURE_PATHS.v13, computeFullV13VaultParity],
  [VAULT_FULL_FIXTURE_PATHS.v15, computeV15VaultParity],
  [VAULT_FULL_FIXTURE_PATHS.pq, computePqVaultParity],
] as const) {
  const vault = await compute(await readCommittedVaultSeal(path));
  await writeFile(path, `${JSON.stringify(vault, null, 2)}\n`);
  console.log(`wrote ${path}`);
}

{
  const path = VAULT_FULL_FIXTURE_PATHS.migration;
  const committedMigration = await readFile(path, "utf8")
    .then((text) => JSON.parse(text) as Parameters<typeof computeVaultMigrationParity>[0])
    .catch(() => undefined);
  const migration = await computeVaultMigrationParity(committedMigration);
  await writeFile(path, `${JSON.stringify(migration, null, 2)}\n`);
  console.log(`wrote ${path}`);
}
// The G7b vaults hold short arrays Biome collapses; format them as the scan fixtures are.
const vaultPaths = Object.values(VAULT_FULL_FIXTURE_PATHS);
if (Bun.spawnSync(["bunx", "biome", "format", "--write", ...vaultPaths]).exitCode !== 0) {
  throw new Error("biome could not format the G7b vault fixtures");
}

await writeFile(ACTIVITY_PARITY_FIXTURE_PATH, await renderActivityParity());
console.log(`wrote ${ACTIVITY_PARITY_FIXTURE_PATH}`);

await writeFile(STAKING_PARITY_FIXTURE_PATH, await renderStakingParity());
console.log(`wrote ${STAKING_PARITY_FIXTURE_PATH}`);
await writeFile(CALLS_PARITY_FIXTURE_PATH, await renderCallsParity());
console.log(`wrote ${CALLS_PARITY_FIXTURE_PATH}`);
await writeFile(ALLOWANCES_PARITY_FIXTURE_PATH, await renderAllowancesParity());
console.log(`wrote ${ALLOWANCES_PARITY_FIXTURE_PATH}`);
// The RPC override rules (P4) and Starknet name lookups (P5), recomputed in full.
await writeFile(SETTINGS_PARITY_FIXTURE_PATH, await renderSettingsParity());
console.log(`wrote ${SETTINGS_PARITY_FIXTURE_PATH}`);
await writeFile(STARK_NAME_PARITY_FIXTURE_PATH, await renderStarkNameParity());
console.log(`wrote ${STARK_NAME_PARITY_FIXTURE_PATH}`);
await writeFile(ACTIVITY_FEED_FIXTURE_PATH, renderActivityFeedParity());
console.log(`wrote ${ACTIVITY_FEED_FIXTURE_PATH}`);

// The transaction fixture and Send copy tables are part of the same `bun run mobile:parity` run.
await import("./generate-mobile-transaction-vectors");

// So is the multisig transaction fixture (G5), deterministic and recomputed in full.
const multisig = await computeMultisigTransactionFixture();
for (const [path, part] of multisig) {
  await writeFile(path, `${JSON.stringify(part, null, 2)}\n`);
  console.log(`wrote ${path}`);
}
if (Bun.spawnSync(["bunx", "biome", "format", "--write", ...multisig.keys()]).exitCode !== 0) {
  throw new Error("biome could not format the multisig transaction fixtures");
}
// And its import and call-summary cases (G7g).
await writeFile(MULTISIG_IMPORT_FIXTURE_PATH, await renderMultisigImportParity());
console.log(`wrote ${MULTISIG_IMPORT_FIXTURE_PATH}`);
// Removing a guardian or Braavos 2FA, and Home's signability read (audit A14).
await writeFile(ACCOUNT_RECOVERY_FIXTURE_PATH, await renderAccountRecoveryParity());
console.log(`wrote ${ACCOUNT_RECOVERY_FIXTURE_PATH}`);
// A refresh's stale-intent lookups and its SignerLinked read (audits A20, A8).
await writeFile(MULTISIG_REFRESH_FIXTURE_PATH, await renderMultisigRefreshParity());
console.log(`wrote ${MULTISIG_REFRESH_FIXTURE_PATH}`);

console.log(`wrote ${await writeNostrMultisigParity()}`);
for (const path of await writeNostrCoordinationParity()) console.log(`wrote ${path}`);

await writeFile(PORTFOLIO_PARITY_FIXTURE_PATH, await renderPortfolioParity());
console.log(`wrote ${PORTFOLIO_PARITY_FIXTURE_PATH}`);

await writeFile(SWAP_PARITY_FIXTURE_PATH, await renderSwapParity());
console.log(`wrote ${SWAP_PARITY_FIXTURE_PATH}`);

await writeFile(GASLESS_PARITY_FIXTURE_PATH, await renderGaslessParity());
console.log(`wrote ${GASLESS_PARITY_FIXTURE_PATH}`);
// What a confirmed gasless transaction actually charged (audit A21).
await writeFile(GASLESS_CHARGED_PARITY_FIXTURE_PATH, await renderGaslessChargedParity());
console.log(`wrote ${GASLESS_CHARGED_PARITY_FIXTURE_PATH}`);
await writeFile(SPONSORED_DEPLOY_PARITY_FIXTURE_PATH, await renderSponsoredDeployParity());
console.log(`wrote ${SPONSORED_DEPLOY_PARITY_FIXTURE_PATH}`);

// Token removal and the curated held-token scan (audit A11).
await writeFile(TOKENS_UPKEEP_PARITY_FIXTURE_PATH, await renderTokensUpkeepParity());
console.log(`wrote ${TOKENS_UPKEEP_PARITY_FIXTURE_PATH}`);

// The node's own reason for refusing a transaction (audit A12).
await writeFile(NODE_REJECTION_PARITY_FIXTURE_PATH, await renderNodeRejectionParity());
console.log(`wrote ${NODE_REJECTION_PARITY_FIXTURE_PATH}`);

// The slow pass's receipt-fee backfill (audit A13).
await writeFile(ACTIVITY_BACKFILL_PARITY_FIXTURE_PATH, await renderActivityBackfillParity());
console.log(`wrote ${ACTIVITY_BACKFILL_PARITY_FIXTURE_PATH}`);

// Adding the wallet's own accounts after onboarding (audit A15).
await writeFile(OWN_ACCOUNTS_PARITY_FIXTURE_PATH, await renderOwnAccountsParity());
console.log(`wrote ${OWN_ACCOUNTS_PARITY_FIXTURE_PATH}`);
// And by pasted address, with the two-source owner proof (audit A15b, A15c).
await writeFile(ADDRESS_IMPORT_PARITY_FIXTURE_PATH, await renderAddressImportParity());
console.log(`wrote ${ADDRESS_IMPORT_PARITY_FIXTURE_PATH}`);

// What the activity log keeps, and a reverted chain leg (audit A13b, A13c).
await writeFile(ACTIVITY_UPKEEP_PARITY_FIXTURE_PATH, await renderActivityUpkeepParity());
console.log(`wrote ${ACTIVITY_UPKEEP_PARITY_FIXTURE_PATH}`);

// The wallet gateway's coded refusal of a broadcast (audit A3).
await writeFile(GATEWAY_REFUSAL_PARITY_FIXTURE_PATH, await renderGatewayRefusalParity());
console.log(`wrote ${GATEWAY_REFUSAL_PARITY_FIXTURE_PATH}`);

// Remote feature flags (audit A16).
await writeFile(FLAGS_PARITY_FIXTURE_PATH, await renderFlagsParity());
console.log(`wrote ${FLAGS_PARITY_FIXTURE_PATH}`);

// Messages signed for relay: their terms, log and status reads (audit A18).
await writeFile(RELAY_SIGNATURES_PARITY_FIXTURE_PATH, await renderRelaySignaturesParity());
console.log(`wrote ${RELAY_SIGNATURES_PARITY_FIXTURE_PATH}`);

// How a site's STRK20 request is answered: params, registration, notices (audit A19).
await writeFile(STRK20_REQUESTS_PARITY_FIXTURE_PATH, await renderStrk20RequestsParity());
console.log(`wrote ${STRK20_REQUESTS_PARITY_FIXTURE_PATH}`);

await writeFile(DAPP_PARITY_FIXTURE_PATH, await renderDappParity());
console.log(`wrote ${DAPP_PARITY_FIXTURE_PATH}`);

await writeFile(NFTS_PARITY_FIXTURE_PATH, await renderNftsParity());
console.log(`wrote ${NFTS_PARITY_FIXTURE_PATH}`);

// Post-quantum account signing: the composite signature and the validation floor (P18).
await writeFile(PQ_SIGNING_PARITY_FIXTURE_PATH, await renderPqSigningParity());
console.log(`wrote ${PQ_SIGNING_PARITY_FIXTURE_PATH}`);

// So are the privacy fixture and the privacy copy tables.
await import("./generate-mobile-privacy-vectors");
