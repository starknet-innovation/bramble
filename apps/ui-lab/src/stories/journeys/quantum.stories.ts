import { checkpointStory, LAB_META, type LabMeta } from "../../runtime/story-helpers";

const meta: LabMeta = {
  ...LAB_META,
  args: { checkpointId: "quantum-off", scenarioId: "quantum-protection" },
  title: "Wallet journeys/11 Quantum protection",
};

export default meta;

export const TurnOn = checkpointStory("Turn on (hash-based)", "quantum-protection", "quantum-off");
export const TurnOnFalcon = checkpointStory(
  "Turn on (lattice-based)",
  "quantum-protection",
  "quantum-off-falcon",
);
export const Signing = checkpointStory("Signing", "quantum-protection", "quantum-signing");
export const ReviewFee = checkpointStory("Review fee", "quantum-protection", "quantum-review");
export const Waiting = checkpointStory(
  "Waiting for the network",
  "quantum-protection",
  "quantum-submitted",
);
export const Protected = checkpointStory("Protected", "quantum-protection", "quantum-on");
export const StatusUnknown = checkpointStory(
  "Status unknown",
  "quantum-protection",
  "quantum-unknown",
);
export const Imported = checkpointStory(
  "Imported Argent or Braavos",
  "quantum-protection",
  "quantum-imported",
);
export const Unavailable = checkpointStory(
  "Not on this network",
  "quantum-protection",
  "quantum-unavailable",
);
