/**
 * The release publisher's shell is the only code that runs with permission to
 * change a GitHub Release, and it does not check out the tag. These tests run
 * that shell against fake Git and GitHub commands and pin the copy inlined into the workflow.
 */

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOCK_GH, MOCK_GIT } from "./github-release-publish-fixture";

const REPO = join(import.meta.dir, "../..");
const SCRIPT = join(REPO, "scripts/github-release-publish.sh");
const WORKFLOW = join(REPO, ".github/workflows/release-build.yml");

const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);

type ReleaseFile = {
  readonly name: string;
  readonly bytes: string;
  readonly checksum: string;
};

const releaseFile = (name: string, bytes: string): ReleaseFile => {
  const digest = createHash("sha256").update(bytes).digest("hex");
  return { name, bytes, checksum: `${digest}  ${name}\n` };
};

const CHROME = releaseFile("bramble-1.2.3.zip", "chrome-bytes");
const FIREFOX = releaseFile("bramble-firefox-1.2.3.zip", "firefox-bytes");

type PublishResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly log: string;
  readonly output: string;
  readonly state: string;
};

const runPublish = async (
  options: {
    readonly state?: "missing" | "draft" | "published";
    readonly verify?: "ok" | "fail";
    readonly seeded?: readonly ReleaseFile[];
    readonly tag?: string;
    readonly tagCommit?: string;
    readonly draftCommit?: string;
    readonly lightweightTag?: boolean;
    readonly publishedCommit?: string;
    readonly extraAsset?: "draft" | "late" | "final-page";
    readonly immutable?: boolean | "unknown";
    readonly inventoryFails?: boolean;
    readonly downloadFails?: boolean;
    readonly retryVerification?: boolean;
    readonly createFails?: boolean;
    readonly deleteFails?: boolean;
    readonly notes?: boolean;
  } = {},
): Promise<PublishResult & { readonly retry?: PublishResult }> => {
  const root = await mkdtemp(join(tmpdir(), "bramble-release-"));
  try {
    const bin = join(root, "bin");
    const mock = join(root, "mock");
    const artifacts = join(root, "artifacts");
    const assets = join(mock, "assets");
    await mkdir(bin);
    await mkdir(assets, { recursive: true });
    await mkdir(artifacts);
    await writeFile(join(bin, "gh"), MOCK_GH);
    await chmod(join(bin, "gh"), 0o755);
    await writeFile(join(bin, "git"), MOCK_GIT);
    await chmod(join(bin, "git"), 0o755);
    if (options.extraAsset === "draft") {
      await writeFile(join(assets, "operator-notes.txt"), "draft notes");
    }
    if (options.extraAsset === "late") {
      await writeFile(join(mock, "late-asset"), "draft notes");
    }
    if (options.extraAsset === "final-page") {
      await writeFile(join(mock, "final-page"), 'operator "notes"\nsecond line.txt');
    }
    if (options.inventoryFails === true) await writeFile(join(mock, "asset-list-fails"), "1");
    if (options.downloadFails === true) await writeFile(join(mock, "download-fails"), "1");
    await writeFile(join(mock, "state"), options.state ?? "missing");
    await writeFile(join(mock, "verify"), options.verify ?? "ok");
    await writeFile(join(mock, "log"), "");
    if (options.createFails === true) await writeFile(join(mock, "create-fails"), "1");
    if (options.deleteFails === true) await writeFile(join(mock, "delete-fails"), "1");
    const onRelease =
      options.seeded ??
      (options.state === "draft" || options.state === "published" ? [CHROME, FIREFOX] : []);
    for (const file of [CHROME, FIREFOX]) {
      await writeFile(join(artifacts, file.name), file.bytes);
      await writeFile(join(artifacts, `${file.name}.sha256`), file.checksum);
    }
    for (const file of onRelease) {
      await writeFile(join(assets, file.name), file.bytes);
      await writeFile(join(assets, `${file.name}.sha256`), file.checksum);
    }
    if (options.notes !== false) {
      await writeFile(join(artifacts, "release-notes.md"), "notes\n");
    }
    const outputPath = join(root, "github-output");
    await writeFile(outputPath, "");
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      TAG: options.tag ?? "v1.2.3",
      GH_REPO: "bramble-test/bramble-test",
      RELEASE_COMMIT: COMMIT,
      MOCK_TAG_COMMIT: options.tagCommit ?? COMMIT,
      MOCK_DRAFT_COMMIT: options.draftCommit ?? options.tagCommit ?? COMMIT,
      MOCK_PUBLISHED_COMMIT: options.publishedCommit ?? options.tagCommit ?? COMMIT,
      MOCK_TAG_OBJECT: options.lightweightTag === true ? "" : "c".repeat(40),
      ARTIFACT_DIR: artifacts,
      GITHUB_OUTPUT: outputPath,
      MOCK_IMMUTABLE: String(options.immutable ?? false),
      MOCK_DIR: mock,
      MOCK_LOG: join(mock, "log"),
      VERIFY_RETRY_SECONDS: "0",
    };
    const run = async (): Promise<PublishResult> => {
      const proc = Bun.spawn(["bash", SCRIPT], {
        cwd: root,
        env,
        stderr: "pipe",
        stdout: "pipe",
      });
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      const exitCode = await proc.exited;
      return {
        exitCode,
        stdout,
        stderr,
        log: await readFile(join(mock, "log"), "utf8"),
        output: await readFile(outputPath, "utf8"),
        state: await readFile(join(mock, "state"), "utf8"),
      };
    };
    const first = await run();
    if (options.retryVerification !== true) return first;
    await writeFile(join(mock, "verify"), "ok");
    return { ...first, retry: await run() };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

const uploadNames = (log: string): string[] =>
  log
    .split("\n")
    .filter((line) => line.startsWith("release upload "))
    .flatMap((line) => line.split(" ").slice(3))
    .map((path) => path.split("/").at(-1) ?? path)
    .sort();

const published = (result: Awaited<ReturnType<typeof runPublish>>): void => {
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
};

describe("GitHub release publication", () => {
  test("publishes a draft only after the assets match, and never replaces them", async () => {
    const result = await runPublish();
    published(result);
    expect(result.state.trim()).toBe("published");
    expect(result.output).toBe("published_now=true\n");
    expect(result.log).toContain("release create v1.2.3 --draft");
    expect(result.log).toContain("--verify-tag");
    expect(result.log).toContain("release edit v1.2.3 --draft=false");
    expect(result.log).toContain("release verify v1.2.3");
    expect(result.log).toContain("release verify-asset v1.2.3");
    expect(result.log).not.toContain("release delete");
    const uploads = uploadNames(result.log);
    expect(uploads).toEqual([
      "bramble-1.2.3.zip",
      "bramble-1.2.3.zip.sha256",
      "bramble-firefox-1.2.3.zip",
      "bramble-firefox-1.2.3.zip.sha256",
    ]);
  });

  test("deletes a new mutable release whose attestation fails", async () => {
    const result = await runPublish({ verify: "fail" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("attestation for v1.2.3 did not verify");
    expect(result.stdout).toContain("Removed unverified mutable release");
    expect(result.log).toContain("release delete v1.2.3 --yes");
    expect(result.log).not.toContain("--cleanup-tag");
    expect(result.state.trim()).toBe("missing");
    expect(result.output).not.toContain("published_now=true");
  });

  test("keeps a published release when deletion is already refused", async () => {
    const result = await runPublish({ deleteFails: true, verify: "fail" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Could not delete v1.2.3.");
    expect(result.state.trim()).toBe("published");
  });

  test("preserves an immutable release for a verification retry", async () => {
    const result = await runPublish({ immutable: true, verify: "fail", retryVerification: true });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("is public and verification failed");
    expect(result.state.trim()).toBe("published");
    expect(result.log).not.toContain("release delete");
    expect(result.output).toBe("");
    expect(result.retry?.exitCode).toBe(0);
    expect(result.retry?.output).toBe("published_now=false\n");
    expect(result.retry?.log.match(/release edit/g)).toHaveLength(1);
    expect(result.retry?.log).not.toContain("release delete");
  });

  test("preserves a release when GitHub cannot report its immutability", async () => {
    const result = await runPublish({ immutable: "unknown", verify: "fail" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("is public and verification failed");
    expect(result.state.trim()).toBe("published");
    expect(result.log).not.toContain("release delete");
  });

  test("leaves an already published matching release unchanged", async () => {
    const result = await runPublish({ state: "published" });
    published(result);
    expect(result.output).toBe("published_now=false\n");
    expect(result.log).not.toContain("release upload");
    expect(result.log).not.toContain("release create");
    expect(result.log).not.toContain("release delete");
    expect(result.log).toContain("release verify v1.2.3");
    expect(result.stdout).toContain("Leaving it unchanged");
  });

  test("fails an already published release whose attestation does not verify, and keeps it", async () => {
    const result = await runPublish({ state: "published", verify: "fail" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("is public and verification failed");
    expect(result.log).toContain("release verify v1.2.3");
    expect(result.log).not.toContain("release delete");
    expect(result.log).not.toContain("release upload");
    expect(result.state.trim()).toBe("published");
    expect(result.output).toBe("");
  });

  test("never publishes a draft whose assets differ from the build", async () => {
    const different = releaseFile("bramble-1.2.3.zip", "other-bytes");
    const result = await runPublish({ seeded: [different, FIREFOX], state: "draft" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("does not match the built bytes");
    expect(result.log).not.toContain("--draft=false");
    expect(result.log).not.toContain("release delete");
    expect(result.state.trim()).toBe("draft");
  });

  test("fails when published bytes differ and does not delete or upload", async () => {
    const different = releaseFile("bramble-1.2.3.zip", "other-bytes");
    const result = await runPublish({ seeded: [different, FIREFOX], state: "published" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("does not match the built bytes");
    expect(result.log).not.toContain("release upload");
    expect(result.log).not.toContain("release delete");
    expect(result.state.trim()).toBe("published");
  });

  test("keeps a draft with an unexpected attachment out of the release", async () => {
    const result = await runPublish({ extraAsset: "draft", state: "draft" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('+"operator-notes.txt"');
    expect(result.log).not.toContain("release download");
    expect(result.log).not.toContain("--draft=false");
    expect(result.state.trim()).toBe("draft");
  });

  test("rejects a JSON-escaped attachment from a later page", async () => {
    const result = await runPublish({ extraAsset: "final-page", state: "draft" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(JSON.stringify('operator "notes"\nsecond line.txt'));
    expect(result.log).not.toContain("--draft=false");
    expect(result.state.trim()).toBe("draft");
  });

  test("fails on a listing error even if the API prints the expected names", async () => {
    const result = await runPublish({ inventoryFails: true, state: "draft" });
    expect(result.exitCode).toBe(1);
    expect(result.log).not.toContain("--draft=false");
    expect(result.state.trim()).toBe("draft");
  });

  test("checks the exact inventory after publication", async () => {
    const result = await runPublish({ extraAsset: "late", immutable: true });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('+"operator-notes.txt"');
    expect(result.stdout).toContain("is public and verification failed");
    expect(result.state.trim()).toBe("published");
    expect(result.log).not.toContain("release delete");
    expect(result.output).toBe("");
  });

  test("removes a newly published mutable release whose inventory fails verification", async () => {
    const result = await runPublish({ extraAsset: "late" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Removed unverified mutable release");
    expect(result.state.trim()).toBe("missing");
    expect(result.log).toContain("release delete v1.2.3 --yes");
  });

  test("fails published verification when the download exits nonzero with files present", async () => {
    const result = await runPublish({ downloadFails: true, immutable: true });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("is public and verification failed");
    expect(result.log).not.toContain("release verify");
    expect(result.log).not.toContain("release delete");
    expect(result.output).toBe("");
  });

  test("rechecks the tag after preparing the draft", async () => {
    const result = await runPublish({ draftCommit: OTHER_COMMIT });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(`resolves to ${OTHER_COMMIT}, expected ${COMMIT}`);
    expect(result.log).not.toContain("--draft=false");
    expect(result.state.trim()).toBe("draft");
  });

  test("accepts a lightweight tag pointing to the built commit", async () => {
    published(await runPublish({ lightweightTag: true, state: "published" }));
  });

  test.each(["", OTHER_COMMIT])(
    "refuses a missing or mismatched tag before changing a draft (%s)",
    async (tagCommit) => {
      const result = await runPublish({ tagCommit });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain(
        tagCommit ? `expected ${COMMIT}` : "Could not resolve release tag",
      );
      expect(result.log).not.toContain("release create");
      expect(result.log).not.toContain("release upload");
      expect(result.state.trim()).toBe("missing");
    },
  );

  test("rejects a tag mismatch after publishing or when reusing a release", async () => {
    for (const state of ["missing", "published"] as const) {
      const result = await runPublish({ immutable: true, publishedCommit: OTHER_COMMIT, state });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain(`resolves to ${OTHER_COMMIT}, expected ${COMMIT}`);
      expect(result.log).not.toContain("release verify");
      expect(result.log).not.toContain("release delete");
      expect(result.state.trim()).toBe("published");
      if (state === "missing") expect(result.stdout).toContain("is public and verification failed");
      expect(result.output).toBe("");
    }
  });

  test("uploads only assets that are not already on a draft", async () => {
    const result = await runPublish({ seeded: [CHROME], state: "draft" });
    published(result);
    expect(uploadNames(result.log)).toEqual([
      "bramble-firefox-1.2.3.zip",
      "bramble-firefox-1.2.3.zip.sha256",
    ]);
  });

  test("finishes a draft when creating the release loses a race", async () => {
    const result = await runPublish({ createFails: true });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("lost the create race");
    expect(result.stdout).toContain("continuing if a release now exists");
    expect(result.state.trim()).toBe("published");
  });

  test("rejects a tag that is not vX.Y.Z before calling gh", async () => {
    const result = await runPublish({ tag: "v1.2.3-rc.1" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Release tag must match vX.Y.Z exactly.");
    expect(result.log).toBe("");
  });

  test("the workflow publish job inlines this script", async () => {
    const script = (await Bun.file(SCRIPT).text()).replace(/\n$/, "");
    const indented = script
      .split("\n")
      .map((line) => (line.length === 0 ? "" : `          ${line}`))
      .join("\n");
    expect(await Bun.file(WORKFLOW).text()).toContain(indented);
  });
});
