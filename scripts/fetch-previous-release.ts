/**
 * Fetches the previous Chrome release build for the upgrade E2E test
 * (`tests/e2e/upgrade-from-previous.e2e.ts`).
 *
 * Usage: `bun scripts/fetch-previous-release.ts <out-dir> [X.Y.Z]`
 *
 * Without a version it picks the newest `vX.Y.Z` tag at or below the
 * repository's `package.json` version: the release live users run, which on
 * `main` is usually the tag of that very version. Pre-release tags never win. It downloads
 * `bramble-<v>.zip` and its `.sha256` over public HTTPS, checks the
 * digest, unzips into `<out-dir>` (which must not exist yet), checks the
 * unpacked manifest carries that version, and prints `<out-dir>`. Any mismatch
 * exits non-zero with nothing left in `<out-dir>`. The digest is published
 * beside the zip, so it guards against a corrupt or swapped download, not a
 * compromised release. A tag whose zip is not published yet (`release.yml`
 * keeps a new release as a draft until a maintainer publishes it) gives way to
 * the next older release, at most two steps back, saying so on stderr; with an
 * explicit version there is no fallback. A refused or dropped download is
 * retried twice. Tags come from `git ls-remote`, not the REST API, whose
 * anonymous limit (60 an hour per IP) a shared runner IP can exhaust. No
 * token: the repository is public, so the nightly hands this script no
 * credential.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPOSITORY = "starknet-innovation/bramble";
const SEMVER_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

const parts = (version: string): readonly number[] | undefined => {
  const match = SEMVER_TAG.exec(`v${version}`);
  return match ? match.slice(1).map(Number) : undefined;
};

const below = (a: readonly number[], b: readonly number[]): boolean => {
  for (const [index, value] of a.entries()) {
    const other = b[index] ?? 0;
    if (value !== other) return value < other;
  }
  return false;
};

/** How many older releases the fetch may fall back to past an unpublished one. */
const MAX_FALLBACKS = 2;
const DOWNLOAD_ATTEMPTS = 3;

/**
 * The `vX.Y.Z` tags at or below `current`, newest first. Tags in any other
 * shape are ignored, so a prerelease suffix never appears. Pure. Throws if
 * `current` is not `X.Y.Z`.
 */
export const previousReleaseTags = (tags: readonly string[], current: string): string[] => {
  const ceiling = parts(current);
  if (!ceiling) throw new Error(`package version ${current} is not X.Y.Z`);
  return tags
    .flatMap((tag) => {
      const version = SEMVER_TAG.test(tag) ? parts(tag.slice(1)) : undefined;
      return version && !below(ceiling, version) ? [{ tag, version }] : [];
    })
    .sort((a, b) => (below(a.version, b.version) ? 1 : below(b.version, a.version) ? -1 : 0))
    .map(({ tag }) => tag);
};

/**
 * The newest `vX.Y.Z` tag at or below `current`, or `undefined` when none is.
 * Pure. Throws if `current` is not `X.Y.Z`.
 */
export const previousReleaseTag = (tags: readonly string[], current: string): string | undefined =>
  previousReleaseTags(tags, current)[0];

/** A release asset that is not downloadable: the release is a draft or lacks it. */
class NotPublished extends Error {}

const run = (command: readonly string[]): string => {
  // A stalled network call fails the fetch instead of holding the nightly job.
  const result = Bun.spawnSync([...command], {
    stderr: "inherit",
    stdout: "pipe",
    timeout: 120_000,
  });
  if (result.exitCode !== 0) throw new Error(`${command[0]} exited with ${result.exitCode}`);
  return result.stdout.toString();
};

// A 404 is final (the asset is not published). A dropped connection, also
// mid-body, a 429 or a 5xx is retried after a pause, since GitHub's download
// host has brief outages; anything else fails at once.
const get = async (url: string): Promise<Uint8Array> => {
  for (let attempt = 1; ; attempt += 1) {
    let status: number | undefined;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
      status = response.status;
      if (status === 404) throw new NotPublished(`${url} returned HTTP 404`);
      if (!response.ok) throw new Error(`${url} returned HTTP ${status}`);
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      const retryable = status === undefined || status === 429 || status >= 500 || status < 300;
      if (error instanceof NotPublished || !retryable || attempt >= DOWNLOAD_ATTEMPTS) throw error;
    }
    await Bun.sleep(10_000 * attempt);
  }
};

// Downloads `tag`'s Chrome zip, checks its digest and unpacks it into `out`.
const fetchRelease = async (tag: string, out: string): Promise<void> => {
  const version = tag.slice(1);
  const zipName = `bramble-${version}.zip`;
  const download = await mkdtemp(join(tmpdir(), "bramble-previous-"));
  try {
    const base = `https://github.com/${REPOSITORY}/releases/download/${tag}`;
    for (const name of [zipName, `${zipName}.sha256`]) {
      await writeFile(join(download, name), await get(`${base}/${name}`));
    }
    const expected = (await readFile(join(download, `${zipName}.sha256`), "utf8")).trim();
    const actual = createHash("sha256")
      .update(await readFile(join(download, zipName)))
      .digest("hex");
    if (expected !== `${actual}  ${zipName}`) {
      throw new Error(`${zipName} digest mismatch: expected "${expected}", got ${actual}`);
    }
    run(["unzip", "-q", join(download, zipName), "-d", out]);
    const manifest = (await Bun.file(join(out, "manifest.json")).json()) as { version: unknown };
    if (manifest.version !== version) {
      throw new Error(`unpacked manifest is ${String(manifest.version)}, expected ${version}`);
    }
  } catch (error) {
    await rm(out, { force: true, recursive: true });
    throw error;
  } finally {
    await rm(download, { force: true, recursive: true });
  }
};

const main = async (outArg: string | undefined, versionArg: string | undefined): Promise<void> => {
  if (!outArg) throw new Error("usage: fetch-previous-release.ts <out-dir> [X.Y.Z]");
  const out = resolve(outArg);
  // Required absent, so the cleanup on failure below can only remove what this run wrote.
  if (existsSync(out)) throw new Error(`${out} already exists; remove it first`);
  if (!Bun.which("unzip")) throw new Error("unzip is not installed on this machine");
  let candidates: string[];
  if (versionArg) {
    if (!parts(versionArg)) throw new Error(`version ${versionArg} is not X.Y.Z`);
    candidates = [`v${versionArg}`];
  } else {
    const pkg = (await Bun.file(join(dirname(import.meta.dir), "package.json")).json()) as {
      version: unknown;
    };
    const tags = run([
      "git",
      "ls-remote",
      "--tags",
      "--refs",
      `https://github.com/${REPOSITORY}.git`,
    ])
      .split("\n")
      .map((line) => line.split("refs/tags/")[1] ?? "");
    candidates = previousReleaseTags(tags, String(pkg.version)).slice(0, MAX_FALLBACKS + 1);
    if (candidates.length === 0) throw new Error(`no release at or below ${String(pkg.version)}`);
  }
  for (const [index, tag] of candidates.entries()) {
    try {
      await fetchRelease(tag, out);
      break;
    } catch (error) {
      const next = candidates[index + 1];
      if (!(error instanceof NotPublished) || next === undefined) throw error;
      console.error(`fetch-previous-release: ${tag} has no published zip yet; using ${next}`);
    }
  }
  console.log(out);
};

if (import.meta.main) {
  await main(process.argv[2], process.argv[3]).catch((error: unknown) => {
    console.error(`fetch-previous-release: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
}
