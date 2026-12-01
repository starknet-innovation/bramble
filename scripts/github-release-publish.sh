#!/usr/bin/env bash
# Publish one Bramble release without replacing assets.
#
# The release workflow inlines this file into a job that does not check out
# the tag. A test fails if the two copies drift. The job creates a draft,
# uploads missing assets, compares the inventory and bytes with the build,
# and checks the tag still names the build commit before publishing. Immutable
# releases then freeze the assets and tag. If this run published the release
# and `gh release verify`
# does not succeed, the release is deleted when GitHub still allows it and the
# tag is left in place. An already published release is verified the same way
# and left untouched; a failure there only fails the run.
set -euo pipefail
shopt -s nullglob

if [[ ! "${TAG:-}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::Release tag must match vX.Y.Z exactly."
  exit 1
fi

if [[ ! "${RELEASE_COMMIT:-}" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Release commit must be a full lowercase SHA-1."
  exit 1
fi

ARTIFACT_DIR="${ARTIFACT_DIR:-artifacts}"
version="${TAG#v}"
chromium="bramble-${version}.zip"
firefox="bramble-firefox-${version}.zip"
expected=("$chromium" "$firefox" "$chromium.sha256" "$firefox.sha256")

note() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf 'published_now=%s\n' "$1" >> "$GITHUB_OUTPUT"
  fi
}

refresh_state() {
  local draft
  if draft="$(gh release view "$TAG" --json isDraft --jq .isDraft 2>/dev/null)"; then
    if [ "$draft" = "true" ]; then
      state=draft
    else
      state=published
    fi
  else
    state=missing
  fi
}

asset_names() {
  local release_id
  release_id="$(gh release view "$TAG" --json databaseId --jq .databaseId)" || return 1
  [[ "$release_id" =~ ^[1-9][0-9]*$ ]] || return 1
  gh api --paginate "repos/$GH_REPO/releases/$release_id/assets?per_page=100" \
    --jq '.[].name | @json' | LC_ALL=C sort
}

upload_missing() {
  local names name missing=()
  names="$(asset_names)" || return 1
  for name in "${expected[@]}"; do
    if [[ $'\n'"$names"$'\n' != *$'\n'"\"$name\""$'\n'* ]]; then
      missing+=("$ARTIFACT_DIR/$name")
    fi
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    gh release upload "$TAG" "${missing[@]}"
  fi
}

download_assets() {
  rm -rf "$1"
  mkdir -p "$1"
  gh release download "$TAG" --dir "$1" \
    --pattern "$chromium" --pattern "$chromium.sha256" --pattern "$firefox" --pattern "$firefox.sha256"
}

compare_assets() {
  local actual="$1" name names wanted
  names="$(asset_names)" || return 1
  wanted="$(printf '"%s"\n' "${expected[@]}" | LC_ALL=C sort)"
  if [ "$names" != "$wanted" ]; then
    echo "::error::Release asset list differs from the build. Review unexpected or missing attachments."
    diff -u --label expected --label attached <(printf '%s\n' "$wanted") <(printf '%s\n' "$names") || true
    return 1
  fi
  for name in "${expected[@]}"; do
    if ! cmp -s "$ARTIFACT_DIR/$name" "$actual/$name"; then
      echo "::error::Release asset ${name} does not match the built bytes. Refusing to replace it."
      return 1
    fi
  done
  (cd "$actual" && sha256sum -c -- "$chromium.sha256" "$firefox.sha256")
}

require_tag_commit() {
  local ref="refs/tags/$TAG" actual
  # ls-remote returns the peeled commit alongside the annotated tag object.
  if ! actual="$(git ls-remote --exit-code "${GITHUB_SERVER_URL:-https://github.com}/$GH_REPO.git" "$ref" "$ref^{}" |
    awk -v ref="$ref" '$2 == ref {tag = $1} $2 == ref "^{}" {peeled = $1} END {print (peeled == "" ? tag : peeled)}')"; then
    echo "::error::Could not resolve release tag ${TAG}."
    return 1
  fi
  if [ "$actual" != "$RELEASE_COMMIT" ]; then
    echo "::error::Release tag ${TAG} resolves to ${actual:-nothing}, expected ${RELEASE_COMMIT}."
    return 1
  fi
}

verify_published() {
  local attempt
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if gh release verify "$TAG" \
      && gh release verify-asset "$TAG" "$1" \
      && gh release verify-asset "$TAG" "$2"; then
      return 0
    fi
    echo "Release attestation for ${TAG} is not ready (attempt ${attempt})."
    sleep "${VERIFY_RETRY_SECONDS:-10}"
  done
  return 1
}

built=("$ARTIFACT_DIR"/*.zip "$ARTIFACT_DIR"/*.zip.sha256)
if [ "${#built[@]}" -ne "${#expected[@]}" ]; then
  echo "::error::Expected two release zips and their checksums."
  exit 1
fi
for name in "${expected[@]}"; do
  if [ ! -f "$ARTIFACT_DIR/$name" ]; then
    echo "::error::Expected build artifact ${name}."
    exit 1
  fi
done
(cd "$ARTIFACT_DIR" && sha256sum -c -- "$chromium.sha256" "$firefox.sha256")

state=missing
refresh_state
if [ "$state" = "missing" ]; then
  if ! gh release create "$TAG" \
    --draft \
    --title "$TAG" \
    --notes-file "$ARTIFACT_DIR/release-notes.md" \
    --verify-tag; then
    echo "gh release create did not create ${TAG}; continuing if a release now exists."
  fi
  refresh_state
fi

if [ "$state" = "missing" ]; then
  echo "::error::Release ${TAG} does not exist."
  exit 1
fi

if [ "$state" = "published" ]; then
  download_assets published-assets
  compare_assets published-assets
  require_tag_commit
  if ! verify_published "$ARTIFACT_DIR/$chromium" "$ARTIFACT_DIR/$firefox"; then
    echo "::error::Release ${TAG} is already published but its attestation did not verify. Leaving it in place; check it before anyone downloads it."
    exit 1
  fi
  note false
  echo "Release ${TAG} is already published, its assets match and its attestation verifies. Leaving it unchanged."
  exit 0
fi

upload_missing
download_assets draft-assets
compare_assets draft-assets
require_tag_commit
gh release edit "$TAG" --draft=false
download_assets published-assets
compare_assets published-assets
require_tag_commit

if ! verify_published "$ARTIFACT_DIR/$chromium" "$ARTIFACT_DIR/$firefox"; then
  echo "::error::Release ${TAG} was published but its attestation did not verify. Deleting it when GitHub still allows deletion. Enable immutable releases under Settings, General, Releases, then re-run. The tag is left in place."
  gh release delete "$TAG" --yes || echo "Could not delete ${TAG}."
  exit 1
fi

note true
echo "Published ${TAG}."
