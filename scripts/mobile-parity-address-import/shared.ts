/** Values the address-import blocks share. Every address and owner key here is made up. */
import { ACCOUNT_CLASSES } from "@bramble/wallet-model/account-families";

const classLabelled = (label: string): string => {
  const entry = ACCOUNT_CLASSES.find((candidate) => candidate.label === label);
  if (!entry) throw new Error(`no account class labelled ${label}`);
  return entry.classHash;
};

/** The pasted address the lookups read. */
export const PASTED = "0x7e57ad0e55a11ce0000000000000000000000000000000000000000000398";
/** A second pasted address, for a batch with two picks. */
export const PASTED_TWO = "0x7e57ad0e55a11ce0000000000000000000000000000000000000000000399";
/** An owner public key no phrase here derives. */
export const OWNER_KEY = "0x3c1b2a5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081";
export const ARGENT_031 = classLabelled("argent 0.3.1");
export const BRAAVOS_CURRENT = classLabelled("braavos current");
export const BRAAVOS_LEGACY = classLabelled("braavos legacy");
