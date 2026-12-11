/**
 * Every error message the wallet's own code throws, read from the production
 * sources. Shared by the conformance checks that decide what a reader may see
 * (mc-wallet issue 652).
 *
 * Matched on shape: `new <Something>Error("…")` / `new RefusedBeforeWrite("…")`
 * with a literal or a template with no substitutions, plus any literal that
 * opens with a guard prefix passed through a helper ("Unlock session …").
 * Templates with substitutions are left to the family patterns, which the
 * classifier applies to every string at run time.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { uiCatalogs } from "../../packages/presentation/wallet-ui/src/i18n/messages";

const root = join(import.meta.dir, "../..");

/** Where the side panel's error strings are minted. */
export const PANEL_ERROR_SOURCES = [
  "apps/extension/src",
  "packages/features",
  "packages/foundation",
  "packages/platform",
  "packages/presentation/wallet-ui/src/sidepanel",
];

const sourceFiles = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir))) {
    const path = join(dir, entry);
    if (statSync(join(root, path)).isDirectory()) {
      if (entry !== "tests" && entry !== "node_modules") out.push(...sourceFiles(path));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
};

// `new <Something>Error(` / `new RefusedBeforeWrite(` with a literal or template.
const THROWN = /new\s+([A-Z]\w*)\(\s*(["`])((?:(?!\2)[^\\]|\\.)*)\2/g;
// `new <Something>Error(CONSTANT)` and `{ error: CONSTANT }`.
const THROWN_CONSTANT = /new\s+([A-Z]\w*)\(\s*([A-Z][A-Z0-9_]+)\s*[,)]/g;
// `{ error: "…" }` / `{ error: `…` }` replies, including multi-line ones.
const REPLY = /\berror:\s*(["`])((?:(?!\1)[^\\]|\\.){3,400})\1/g;
const REPLY_CONSTANT = /\berror:\s*([A-Z][A-Z0-9_]+)\b/g;
// `invariant(condition, "…")`.
const INVARIANT = /\binvariant\(\s*[^,]+,\s*(["`])((?:(?!\1)[^\\]|\\.)*)\1/g;
// The fallback a panel helper shows when a reply or rejection carries no
// message of its own: the second argument of `responseError`, `errorText`,
// `errorDetails`, `errorLine`, or `errorMessage` (errors audit F6).
const FALLBACK =
  /\b(?:responseError|errorText|errorDetails|errorLine|errorMessage)\(\s*[^,()]+(?:\([^()]*\))?\s*,\s*(["`])((?:(?!\1)[^\\]|\\.)*)\1/g;
// The same fallback passed as a named string constant (`errorDetails(e, RECOVERY_REVIEW_FAILED)`).
const FALLBACK_CONSTANT =
  /\b(?:responseError|errorText|errorDetails|errorLine|errorMessage)\(\s*[^,()]+(?:\([^()]*\))?\s*,\s*([A-Z][A-Z0-9_]+)\s*[,)]/g;
// A curated privacy prerequisite's sentence: `new PrivacyBlockerError(kind, "…")`.
const BLOCKER = /new\s+PrivacyBlockerError\(\s*[^,]+,\s*(["`])((?:(?!\1)[^\\]|\\.)*)\1/g;
// Literals that open with a guard prefix passed through a helper.
const GUARD_LITERAL = /"((?:Unlock session|Krusty KMS) [^"]+)"/g;
// A fallback can be a UI catalog message, passed as `t("key")` or bound first
// as `const fallback = t("key")`, and a reply can carry one as `error: t("key")`;
// each is read as its English source text, which is what an English reader
// sees and what the copy tables are keyed on. A `{fact}` placeholder reads as
// `x`, exactly as a `${…}` in a template literal does below.
const FALLBACK_MESSAGE =
  /\b(?:responseError|errorText|errorDetails|errorLine|errorMessage)\(\s*[^,()]+(?:\([^()]*\))?\s*,\s*t\(\s*"([\w.]+)"/g;
const FALLBACK_BINDING = /\bconst\s+fallback\s*=\s*t\(\s*"([\w.]+)"/g;
const REPLY_MESSAGE = /\berror:\s*t\(\s*"([\w.]+)"/g;
const englishMessages: Readonly<Record<string, string>> = uiCatalogs.en;
const catalogFallbacks = (src: string): readonly string[] =>
  [FALLBACK_MESSAGE, FALLBACK_BINDING, REPLY_MESSAGE].flatMap((pattern) =>
    [...src.matchAll(pattern)].flatMap((match) => {
      const text = match[1] === undefined ? undefined : englishMessages[match[1]];
      return text === undefined ? [] : [text.replace(/\{[A-Za-z][A-Za-z0-9]*\}/gu, "x")];
    }),
  );
// Refusals a policy returns rather than throws (`return "…"`, or a ternary
// branch), read only from the modules that mint them: everywhere else a
// returned string is ordinary data.
const REFUSAL_SOURCES = [
  "apps/extension/src/background/transactions/swap-build-policy.ts",
  "apps/extension/src/background/approvals/approval-limits.ts",
  "packages/foundation/wallet-model/src/swap/avnu-route.ts",
  // `privacyShortfall`, the balance refusal private actions raise before signing.
  "packages/foundation/wallet-protocol/src/privacy/privacy-blocker.ts",
];
const RETURNED = /(?:\breturn|[?:])\s*(["`])((?:(?!\1)[^\\]|\\.){3,400})\1/g;
// `const NAME = "…"` / `` const NAME = `…` `` string constants.
const STRING_CONSTANT = /\bconst\s+([A-Z][A-Z0-9_]+)\s*=\s*(["`])((?:(?!\2)[^\\]|\\.)*)\2/g;

// Patterns whose capture group `group` is the message literal itself.
const LITERAL_PATTERNS: readonly (readonly [RegExp, number])[] = [
  [REPLY, 2],
  [INVARIANT, 2],
  [FALLBACK, 2],
  [BLOCKER, 2],
  [GUARD_LITERAL, 1],
];

/** A thrown message and the file it is minted in. */
export interface ThrownMessage {
  readonly raw: string;
  readonly file: string;
}

const readSources = (dirs: readonly string[]): readonly (readonly [string, string])[] =>
  dirs.flatMap((dir) =>
    sourceFiles(dir).map((file) => [file, readFileSync(join(root, file), "utf8")] as const),
  );

// Resolves `${NAME}` against the scanned string constants (iterated, so a
// constant built from another resolves too); any other substitution becomes
// "x", the shape a runtime value takes in the classifier's eyes.
const resolver = (sources: readonly (readonly [string, string])[]) => {
  const constants = new Map<string, string>();
  for (const [, src] of sources) {
    for (const match of src.matchAll(STRING_CONSTANT)) {
      const [, name, , value] = match;
      if (name && value !== undefined && !constants.has(name)) constants.set(name, value);
    }
  }
  const resolve = (text: string, depth = 0): string =>
    text.replace(/\$\{\s*([A-Za-z_$][\w$.]*)\s*\}|\$\{[^}]*\}/g, (_whole, name?: string) => {
      const value = name ? constants.get(name) : undefined;
      return value !== undefined && depth < 4 ? resolve(value, depth + 1) : "x";
    });
  return { constants, resolve };
};

// Names of string constants passed as a reply's `error:` or as a fallback.
const namedConstants = (src: string): readonly string[] =>
  [...src.matchAll(REPLY_CONSTANT), ...src.matchAll(FALLBACK_CONSTANT)].flatMap((match) =>
    match[1] ? [match[1]] : [],
  );

/**
 * Every distinct message the wallet's own code throws, replies with, or (in
 * REFUSAL_SOURCES) returns under `dirs`, with one file that mints it. A
 * message with no space is kept too: it is a Ledger rejection code, or a
 * constructor's first argument the tests account for. Templates are resolved against string
 * constants; unresolved substitutions read as "x".
 */
export const thrownMessages = (dirs: readonly string[]): readonly ThrownMessage[] => {
  const sources = readSources(dirs);
  const { constants, resolve } = resolver(sources);
  const found = new Map<string, string>();
  const add = (raw: string | undefined, file: string): void => {
    if (raw === undefined) return;
    const text = resolve(raw).trim();
    if (text.length >= 3 && !found.has(text)) found.set(text, file);
  };
  for (const [file, src] of sources) {
    for (const match of src.matchAll(THROWN)) {
      if (match[1] && /Error|Refused/.test(match[1])) add(match[3], file);
    }
    for (const match of src.matchAll(THROWN_CONSTANT)) {
      if (match[1] && /Error|Refused/.test(match[1]) && match[2])
        add(constants.get(match[2]), file);
    }
    for (const [pattern, group] of LITERAL_PATTERNS) {
      for (const match of src.matchAll(pattern)) add(match[group], file);
    }
    for (const text of catalogFallbacks(src)) add(text, file);
    for (const name of namedConstants(src)) add(constants.get(name), file);
    if (REFUSAL_SOURCES.includes(file)) {
      // A refusal is a sentence; a one-word branch here is data ("route").
      for (const match of src.matchAll(RETURNED)) {
        if (match[2] && /\s/.test(match[2])) add(match[2], file);
      }
    }
  }
  return [...found].map(([raw, file]) => ({ file, raw }));
};
