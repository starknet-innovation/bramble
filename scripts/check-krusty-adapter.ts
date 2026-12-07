/**
 * Verifies the exact published Krusty KMS package before it enters the wallet.
 *
 * Bun's frozen lockfile pins the immutable npm tarball and its registry
 * integrity. This gate additionally pins both runtime files copied into the
 * extension, rejects package metadata or lifecycle-script drift, then runs the
 * wallet's known-answer and Nostr round-trip checks through the real adapter.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createKrustyKms } from "@bramble/kms-krusty/adapter";
import { deriveAccount } from "@bramble/vault/accounts";
import { DEFAULT_NETWORK, isStarkFieldElement } from "@bramble/wallet-model/networks";

const packageName = "@starknetfoundation/krusty-kms-wasm";
const packageVersion = "4.0.0";
const packageRoot = `node_modules/${packageName}`;
const packageManifest = `${packageRoot}/package.json`;
const wasmPackage = `${packageRoot}/krusty_kms_wasm.js`;
const wasmBinary = `${packageRoot}/krusty_kms_wasm_bg.wasm`;
const expectedRuntimeDigests: Readonly<Record<string, string>> = {
  [wasmPackage]: "9076c74fb1428dd3cf760be58a8ae5b39227b4a75430fb44f3cf3d5fac750866",
  [wasmBinary]: "75f37a6f3979416f8ce401a8b7498cf91e175b031f3d1032a9ac9677a4d7a9dd",
};

// A published BIP-39 test phrase, never a wallet phrase: it exists so the
// vectors below are reproducible by anyone auditing a build.
const referenceMnemonic =
  "legal winner thank year wave sausage worth useful legal winner thank yellow";
const referenceAccount = {
  address: "0x340cfbd6cf1d384e7029ccd7cdec84b22b53d2fcffdb005d499e580ec361069",
  publicKeyX: "0xb7ff7bf7404503b6df17fa28ea02dd529e58ddd0cfb3232db83ef27630f6aa",
  publicKeyY: "0x403f8f345048a2a3da2f834a14daab97f61e0c0dbb886a90674355f5b29c5d2",
} as const;
const referenceSignature = {
  r: "0x4bbe22478347f1672ccd19d540c47d77ec9dc52d8fb21aeacf8889dfd5282d3",
  s: "0x303baae9f9559ff686c55436408d771a51777c371f22e4db1e133a6c0384f4b",
} as const;
const referenceViewingKeyChainId = "0x534e5f5345504f4c4941";
const referenceViewingKeyPool = "0x123";
const referenceViewingKey = "0x27cae3ff78010cbec0f29c0c94420cc4d41ca326d664e510cca4dcc6082beb3";
// Ready (Argent X) re-seeds BIP-32 with the ETH key as a number, dropping its
// leading zero bytes. This published throwaway phrase has an ETH key starting
// with 0x00, so it pins Krusty 3.x's corrected derivation: Krusty <= 2.0 gave
// a different key here than Argent X. Vector from Krusty's own
// `argent_double_derivation_strips_leading_zero_eth_key_bytes` test, which
// takes it from Argent X's `keyDerivation.ts`.
const readyLeadingZeroMnemonic =
  "verify burst quarter genuine artefact arrow spot keep ecology confirm sorry sauce";
const readyLeadingZeroKey = "0x78fb8e59a8c26d6f4204bcedd6e8427fdf8be8e3081d2d09ac01526c718326b";

const artifactDigest = async (path: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

const manifest = JSON.parse(await readFile(packageManifest, "utf8")) as Record<string, unknown>;
if (
  manifest["name"] !== packageName ||
  manifest["version"] !== packageVersion ||
  manifest["type"] !== "module" ||
  manifest["main"] !== "krusty_kms_wasm.js" ||
  Object.hasOwn(manifest, "browser") ||
  Object.hasOwn(manifest, "exports") ||
  Object.hasOwn(manifest, "module") ||
  JSON.stringify(manifest["files"]) !==
    JSON.stringify(["krusty_kms_wasm_bg.wasm", "krusty_kms_wasm.js", "krusty_kms_wasm.d.ts"]) ||
  Object.hasOwn(manifest, "scripts")
) {
  throw new Error(`Krusty KMS must be the script-free published ${packageName}@${packageVersion}`);
}
for (const [path, expectedDigest] of Object.entries(expectedRuntimeDigests)) {
  if ((await artifactDigest(path)) !== expectedDigest) {
    throw new Error(
      `Krusty KMS runtime does not match the published ${packageName}@${packageVersion}: ${path}`,
    );
  }
}

const kms = createKrustyKms(await import("@starknetfoundation/krusty-kms-wasm"));
const mnemonic = await kms.generateMnemonic(12);

if (!(await kms.validateMnemonic(mnemonic))) {
  throw new Error("Krusty KMS generated an invalid mnemonic");
}

const { account, privateKey } = await deriveAccount(kms, {
  accountContractType: "openzeppelin",
  mnemonic,
  networkId: DEFAULT_NETWORK.id,
});
const signature = await kms.signStarkHash(privateKey, "0x1");
const viewingKey = await kms.deriveStrk20ViewingKey(
  privateKey,
  referenceViewingKeyChainId,
  referenceViewingKeyPool,
);
const nostrPublicKey = await kms.deriveNostrPublicKey(mnemonic, 0, 0);
const giftWrap = await kms.wrapNostrApplicationData(
  mnemonic,
  0,
  0,
  nostrPublicKey,
  "bramble.check",
  "round-trip",
);
const opened = await kms.openNostrApplicationData(mnemonic, 0, 0, giftWrap);

if (
  account.networkId !== DEFAULT_NETWORK.id ||
  !isStarkFieldElement(account.address) ||
  !isStarkFieldElement(viewingKey) ||
  BigInt(viewingKey) === 0n ||
  opened.content !== "round-trip" ||
  opened.identifier !== "bramble.check" ||
  opened.senderPublicKey !== nostrPublicKey ||
  ![signature.publicKey, signature.r, signature.s].every(isStarkFieldElement)
) {
  throw new Error("Krusty KMS returned an invalid Stark signature");
}

// The hashes above establish bytes; these vectors establish the wallet-facing
// derivation, signing, viewing-key, and authenticated Nostr behavior expected
// from those bytes.
const { account: knownAccount, privateKey: knownPrivateKey } = await deriveAccount(kms, {
  accountContractType: "openzeppelin",
  mnemonic: referenceMnemonic,
  networkId: DEFAULT_NETWORK.id,
});
const knownSignature = await kms.signStarkHash(knownPrivateKey, "0x1");
const knownViewingKey = await kms.deriveStrk20ViewingKey(
  "0x1",
  referenceViewingKeyChainId,
  referenceViewingKeyPool,
);
const readyKeypair = await kms.deriveArgentLegacyKeypair(readyLeadingZeroMnemonic, 0);
const readyPublicKey = await kms.deriveArgentLegacyPublicKey(readyLeadingZeroMnemonic, 0);

if (
  !("publicKeyY" in knownAccount) ||
  knownAccount.address !== referenceAccount.address ||
  knownAccount.publicKeyX !== referenceAccount.publicKeyX ||
  knownAccount.publicKeyY !== referenceAccount.publicKeyY ||
  knownSignature.publicKey !== referenceAccount.publicKeyX ||
  knownSignature.r !== referenceSignature.r ||
  knownSignature.s !== referenceSignature.s ||
  knownViewingKey !== referenceViewingKey ||
  // Compared, never printed: a failure names no key material.
  readyKeypair.privateKey !== readyLeadingZeroKey ||
  // The public-only export must agree with the keypair it stands in for.
  readyPublicKey !== readyKeypair.publicKeyX
) {
  throw new Error("Krusty KMS known-answer vectors do not match the reviewed build");
}

// Post-quantum account signers (issue 1140), required: a build without them
// is not the reviewed one. Krusty's own vectors (pq_account_vectors.json at
// krusty-kms de859d2), over the published BIP-39 test phrase. Keys and
// signatures are pinned by the SHA-256 of their comma-joined canonical felts,
// so the gate stays short; the Rust, Python and Cairo checks pin the felts.
const pqMnemonic =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const pqVectors = [
  [
    1,
    undefined,
    0,
    "0x5a1e5",
    "281680aa686afc6f7c1a435d831e7f760c5ffaef167f607a918dd66677aa26c9",
    "29ed84302a4d97e0d21d048a7b30a5d3ab14181dca559dfc85fd934b7485bc53",
  ],
  [
    1,
    "TREZOR",
    1,
    "0x7a3b2c1d0e0f00112233445566778899aabbccddeeff0011223344556677889",
    "5bb8abe51df55869902351ac7e274eb037a6c9cee22b1f4ed643f6c8211a2744",
    "c6473b44cd0ce977c22790c34d94af4ca1169f25a5a1e9384d336f7087e882ef",
  ],
  [
    2,
    undefined,
    0,
    "0x5a1e5",
    "6e72f2991f09028d7c9d79682fe298b4281828b97884402b4b9f4998a99a5c48",
    "6d6eaec079a9f2e50fa86123ccf501ae6b38b739a7aad4b164fd05e09bfd8540",
  ],
  [
    2,
    "TREZOR",
    1,
    "0x7a3b2c1d0e0f00112233445566778899aabbccddeeff0011223344556677889",
    "edf0f96bc333bd9f8ae1d3381974d09300cca7c863595441506c03d3f819765a",
    "6e30d3c79eb2ed6e1a51cd34c3b69b163fd8516521275bb6019dec5f6ac8b146",
  ],
] as const;
const feltsDigest = (felts: readonly string[]): string =>
  createHash("sha256").update(felts.join(",")).digest("hex");
// Not on the port (the wallet never verifies), so read from the module.
const { verifyPqHash } = (await import("@starknetfoundation/krusty-kms-wasm")) as Record<
  string,
  unknown
>;
if (!kms.derivePqPublicKey || !kms.signPqHash || typeof verifyPqHash !== "function") {
  throw new Error("Krusty KMS lacks the post-quantum account signers");
}
for (const [scheme, passphrase, index, hash, keyDigest, signatureDigest] of pqVectors) {
  const key = await kms.derivePqPublicKey(pqMnemonic, scheme, index, passphrase);
  const signature = await kms.signPqHash(pqMnemonic, scheme, index, hash, passphrase);
  const tampered = [...signature];
  tampered[tampered.length - 1] = `0x${(BigInt(tampered.at(-1) as string) ^ 1n).toString(16)}`;
  if (
    feltsDigest(key) !== keyDigest ||
    feltsDigest(signature) !== signatureDigest ||
    verifyPqHash(scheme, key, hash, signature) !== true ||
    verifyPqHash(scheme, key, hash, tampered) !== false
  ) {
    throw new Error(
      `Krusty KMS post-quantum vectors do not match the reviewed build (scheme ${scheme})`,
    );
  }
}
