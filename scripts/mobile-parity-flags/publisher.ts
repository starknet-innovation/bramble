/**
 * The flags fixture's publishers: Ed25519 keys from fixed seeds, so every signature in the
 * fixture is reproducible (Ed25519 signing is deterministic). Each seed is SHA-256 over the
 * published parity phrase and a label, computed here and never written out: the fixture carries
 * only public keys and signed documents. These keys sign nothing but this fixture's documents.
 *
 * Documents are built as `packages/features/flags/tests/support/flag-fixture.ts` builds them (the
 * canonical envelope bramble-ff's `build.ts` writes); `rawEnvelope` spells one by hand, for a
 * payload whose text differs from its canonical form (`1.0`, `-0`, a repeated key).
 */
import { canonicalBytes } from "@bramble/flags/canonical";
import { PARITY_MNEMONIC } from "../mobile-parity";

// PKCS #8 header of a raw 32-byte Ed25519 seed (RFC 8410).
const PKCS8_ED25519 = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

// Base64url without padding, as bramble-ff spells keys and signatures.
const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

const signable = (value: unknown): Uint8Array<ArrayBuffer> => {
  const bytes = canonicalBytes(value);
  if (bytes === null) throw new Error("fixture body is not canonicalizable");
  return bytes;
};

/** One fixed publisher key. */
export type Publisher = {
  readonly keyId: string;
  readonly publicKey: string;
  /** The signature over `body`'s canonical bytes. */
  readonly signature: (body: unknown) => Promise<string>;
  /** The published file text for `body`, signed under `keyId` (default: this key's id). */
  readonly sign: (body: unknown, keyId?: string) => Promise<string>;
};

/** A publisher whose seed is SHA-256 over the parity phrase and `label`. */
export const publisher = async (keyId: string, label: string): Promise<Publisher> => {
  const seed = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${PARITY_MNEMONIC}\nbramble-ff parity publisher ${label}`),
    ),
  );
  const der = new Uint8Array(PKCS8_ED25519.length + seed.length);
  der.set(PKCS8_ED25519);
  der.set(seed, PKCS8_ED25519.length);
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, true, ["sign"]);
  const { x } = await crypto.subtle.exportKey("jwk", key);
  if (x === undefined) throw new Error("no public key");
  const signature = async (body: unknown): Promise<string> =>
    b64url(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, signable(body))));
  return {
    keyId,
    publicKey: x,
    signature,
    async sign(body, signer = keyId) {
      const envelope = { keyId: signer, payload: body, signature: await signature(body) };
      return `${new TextDecoder().decode(signable(envelope))}\n`;
    },
  };
};

/** An envelope around `payloadText` as written, signed over `value`'s canonical bytes. */
export const rawEnvelope = async (
  signer: Publisher,
  payloadText: string,
  value: unknown,
): Promise<string> =>
  `{"keyId":${JSON.stringify(signer.keyId)},"payload":${payloadText},"signature":"${await signer.signature(value)}"}`;
