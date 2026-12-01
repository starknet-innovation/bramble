/**
 * The release provenance rules are part of the workflow security gate. These
 * mutations check that removing one control is reported on its own.
 */
import { describe, expect, test } from "bun:test";
import { releaseProvenanceFailures } from "../../scripts/release-provenance-policy";
import { readWorkflowSources, type WorkflowSources } from "../../scripts/workflow-inventory";

const mutate = (
  sources: WorkflowSources,
  workflow: string,
  search: string,
  replacement: string,
): WorkflowSources => {
  const source = sources[workflow] ?? "";
  expect(source).toContain(search);
  return { ...sources, [workflow]: source.replace(search, replacement) };
};

describe("release provenance policy", () => {
  test("accepts the release workflows", async () => {
    expect(releaseProvenanceFailures(await readWorkflowSources())).toEqual([]);
  });

  const cases = [
    {
      name: "rejects a publisher that overwrites an existing asset",
      workflow: "release-build.yml",
      search: "gh release upload",
      replacement: "gh release upload --clobber",
      failure: ".github/workflows/release-build.yml must not overwrite a release asset",
    },
    {
      name: "rejects publishing before the release is a draft with its assets",
      workflow: "release-build.yml",
      search: "--draft \\",
      replacement: "--title \\",
      failure: "assets must be uploaded to a draft before the release is published",
    },
    {
      name: "rejects publishing moved above the upload",
      workflow: "release-build.yml",
      search:
        '          upload_missing\n          compare_assets draft-assets\n          require_tag_commit\n          gh release edit "$TAG" --draft=false\n',
      replacement:
        '          gh release edit "$TAG" --draft=false\n          upload_missing\n          compare_assets draft-assets\n          require_tag_commit\n',
      failure: "the publisher must upload missing assets before it publishes",
    },
    {
      name: "rejects publishing between the upload and the compare",
      workflow: "release-build.yml",
      search:
        '          upload_missing\n          compare_assets draft-assets\n          require_tag_commit\n          gh release edit "$TAG" --draft=false\n',
      replacement:
        '          upload_missing\n          gh release edit "$TAG" --draft=false\n          compare_assets draft-assets\n          require_tag_commit\n',
      failure: "the publisher must compare the draft's assets before it publishes",
    },
    {
      name: "rejects a publisher that omits pages of attachments",
      workflow: "release-build.yml",
      search: "gh api --paginate",
      replacement: "gh api",
      failure: "the publisher must compare the complete release asset list",
    },
    {
      name: "rejects changing a draft before checking the tag",
      workflow: "release-build.yml",
      search: "require_tag_commit\n          state=missing",
      replacement: "state=missing",
      failure: "the publisher must check the tag before modifying a release",
    },
    {
      name: "rejects publishing without checking the tag against the build",
      workflow: "release-build.yml",
      search: "compare_assets draft-assets\n          require_tag_commit",
      replacement: "compare_assets draft-assets",
      failure:
        "the publisher must check the draft inventory and tag immediately before publication",
    },
    {
      name: "rejects omitting the tag check after publication",
      workflow: "release-build.yml",
      search:
        "compare_assets published-assets || return 1\n            require_tag_commit || return 1",
      replacement: "compare_assets published-assets || return 1",
      failure: "the publisher must recheck the asset inventory and tag after publication",
    },
    {
      name: "rejects accepting a published release before verifying it",
      workflow: "release-build.yml",
      search: "            verify_published || fail_public_verification\n",
      replacement: "            exit 0\n            verify_published || fail_public_verification\n",
      failure: "an already published release must have its attestation verified",
    },
    {
      name: "rejects deleting a release without checking that it is mutable",
      workflow: "release-build.yml",
      search: '[ "$immutable" = "false" ]',
      replacement: "true",
      failure: "the publisher may delete only a release confirmed to be mutable",
    },
    {
      name: "rejects an unpinned provenance action",
      workflow: "release-build.yml",
      search: "actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2",
      replacement: "actions/attest@v4",
      failure: "release zips must be signed with the pinned attest action",
    },
    {
      name: "rejects an OIDC token on the self-hosted build",
      workflow: "release-build.yml",
      search: "build-release:\n    permissions:\n      contents: read",
      replacement: "build-release:\n    permissions:\n      contents: read\n      id-token: write",
      failure: "self-hosted release builds must not receive an OIDC token",
    },
    {
      name: "rejects a rebuild that does not compare bytes",
      workflow: "release-verify.yml",
      search: "cmp -s",
      replacement: "true",
      failure: "the release rebuild must compare bytes",
    },
    {
      name: "rejects a tag-driven release that cannot sign provenance",
      workflow: "release.yml",
      search: "id-token: write",
      replacement: "id-token: none",
      failure: "the tag-driven release must grant the attest job an OIDC token",
    },
    {
      name: "rejects treating a draft as a finished release",
      workflow: "auto-release.yml",
      search: "--json isDraft --jq .isDraft",
      replacement: "--json tagName --jq .tagName",
      failure: "auto-release must distinguish a draft from a published release",
    },
  ] as const;

  for (const item of cases) {
    test(item.name, async () => {
      const changed = mutate(
        await readWorkflowSources(),
        item.workflow,
        item.search,
        item.replacement,
      );
      expect(releaseProvenanceFailures(changed)).toContain(item.failure);
    });
  }
});
