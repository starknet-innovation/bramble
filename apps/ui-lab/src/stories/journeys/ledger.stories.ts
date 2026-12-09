import { checkpointStory, LAB_META, type LabMeta } from "../../runtime/story-helpers";

const meta: LabMeta = {
  ...LAB_META,
  args: { checkpointId: "connect", scenarioId: "ledger" },
  title: "Wallet journeys/05 Ledger",
};

export default meta;

export const Connect = checkpointStory("Signing · connect", "ledger", "connect");
export const BrowserChooser = checkpointStory("Signing · browser chooser", "ledger", "connecting");
export const DeviceChoice = checkpointStory("Signing · device choice", "ledger", "devices");
export const CheckApp = checkpointStory("Signing · check app", "ledger", "checking");
export const VerifyAccount = checkpointStory("Signing · verify account", "ledger", "verifying");
export const Approve = checkpointStory("Signing · approve", "ledger", "confirming");
export const Finish = checkpointStory("Signing · finish", "ledger", "submitting");
export const Failure = checkpointStory("Signing · failure", "ledger", "error");

export const ChooseMethod = checkpointStory(
  "Add account · choose method",
  "ledger-onboarding",
  "method",
);
export const ChooseMethodQuantumOff = checkpointStory(
  "Add account · choose method (Quantum protection off)",
  "ledger-onboarding",
  "method-quantum-off",
);
export const ChooseMethodQuantumOn = checkpointStory(
  "Add account · choose method (Quantum protection on)",
  "ledger-onboarding",
  "method-quantum-on",
);
export const ChooseMethodNoLedger = checkpointStory(
  "Add account · choose method (no Ledger transport)",
  "ledger-onboarding",
  "method-no-ledger",
);
export const ChooseImportNoLedger = checkpointStory(
  "Add account · import (no Ledger transport)",
  "ledger-onboarding",
  "method-import-no-ledger",
);
export const ChooseMultisig = checkpointStory(
  "Add account · choose Multisig",
  "ledger-onboarding",
  "method-multisig",
);
export const ChooseDevice = checkpointStory(
  "Add account · choose device",
  "ledger-onboarding",
  "devices",
);
export const SelectAccounts = checkpointStory(
  "Add account · select accounts",
  "ledger-onboarding",
  "accounts",
);
export const PartialAdd = checkpointStory(
  "Add account · partial recovery",
  "ledger-onboarding",
  "partial-add",
);
