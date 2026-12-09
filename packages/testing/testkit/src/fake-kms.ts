/**
 * Minimal fake Krusty KMS for wallet service tests.
 */
export const fakeKms = (validMnemonic = true) => ({
  async deriveNostrPublicKey(
    _mnemonic: string,
    _addressIndex: number,
    _accountIndex: number,
    _passphrase?: string,
  ) {
    return "11".repeat(32);
  },
  async deriveOzAccountAddress(publicKeyX: string, classHash: string, _salt?: string) {
    return `0x${publicKeyX.slice(2)}${classHash.slice(2, 8)}`;
  },
  async deriveStrk20ViewingKey(_privateKey: string, _chainId: string, _poolAddress: string) {
    return "0x654321";
  },
  async deriveArgentLegacyKeypair(_mnemonic: string, addressIndex: number) {
    // Distinct from the plain ladder's keys so a test can tell the schemes
    // apart, and distinct per index so coordinates never collide.
    return {
      privateKey: `0x9${addressIndex.toString(16)}123456`,
      publicKeyX: `0xa9${addressIndex.toString(16)}bc`,
    };
  },
  async deriveArgentLegacyPublicKey(_mnemonic: string, addressIndex: number) {
    // Matches deriveArgentLegacyKeypair, so a fresh restore reads as current.
    return `0xa9${addressIndex.toString(16)}bc`;
  },
  async deriveStarknetKeypair(
    _mnemonic: string,
    _addressIndex: number,
    _accountIndex: number,
    _passphrase?: string,
  ) {
    return {
      privateKey: "0x123456",
      publicKeyX: "0xabc",
      publicKeyY: "0xdef",
    };
  },
  async generateMnemonic(_wordCount?: number) {
    return "habit hope tip crystal because grunt nation idea electric witness alert like";
  },
  async openNostrApplicationData(
    _mnemonic: string,
    _addressIndex: number,
    _accountIndex: number,
    eventJson: string,
    _passphrase?: string,
  ) {
    const event = JSON.parse(eventJson) as { readonly content: string };
    return {
      content: event.content,
      identifier: "bramble.multisig",
      senderPublicKey: "22".repeat(32),
    };
  },
  async getAccountClassHashes() {
    return JSON.stringify({
      oz: {
        "3.0.0": {
          SN_MAIN: "0x111111",
          SN_SEPOLIA: "0xabcdef",
        },
      },
    });
  },
  async signStarkHash(_privateKey: string, _messageHash: string) {
    return {
      publicKey: "0xabc",
      r: "0x1",
      s: "0x2",
    };
  },
  async validateMnemonic(_mnemonic: string) {
    return validMnemonic;
  },
  async wrapNostrApplicationData(
    _mnemonic: string,
    _addressIndex: number,
    _accountIndex: number,
    recipientPublicKey: string,
    _identifier: string,
    content: string,
    _passphrase?: string,
  ) {
    return JSON.stringify({
      content,
      created_at: 1,
      id: "11".repeat(32),
      kind: 1_059,
      pubkey: "22".repeat(32),
      sig: "33".repeat(64),
      tags: [["p", recipientPublicKey]],
    });
  },
});

const PQ_LENGTHS = { 1: { key: 2, signature: 491 }, 2: { key: 29, signature: 60 } } as const;

/**
 * {@link fakeKms} plus post-quantum signers (issue 1140). Keys are distinct
 * per scheme and ladder index; a signature's first felt is the signed hash, so
 * a test can see what was signed. Not cryptography: shapes only.
 */
export const fakePqKms = (validMnemonic = true) => ({
  ...fakeKms(validMnemonic),
  async derivePqPublicKey(_mnemonic: string, scheme: 1 | 2, ladderIndex: number) {
    return Array.from(
      { length: PQ_LENGTHS[scheme].key },
      (_, felt) => `0x${scheme}${ladderIndex.toString(16)}${(felt + 1).toString(16)}`,
    );
  },
  async signPqHash(_mnemonic: string, scheme: 1 | 2, ladderIndex: number, messageHash: string) {
    return [
      messageHash,
      ...Array.from(
        { length: PQ_LENGTHS[scheme].signature - 1 },
        (_, felt) => `0x5${scheme}${ladderIndex.toString(16)}${(felt + 1).toString(16)}`,
      ),
    ];
  },
});
