/** Simulates the remote tag as it reads before, during, and after publishing. */
export const MOCK_GIT = `#!/bin/bash
set -euo pipefail
printf '%s\\n' "$*" >> "$MOCK_LOG"
[ "$1" = "ls-remote" ] && [ "$2" = "--exit-code" ] || exit 97
case "$(cat "$MOCK_DIR/state")" in
  draft) commit="$MOCK_DRAFT_COMMIT" ;;
  published) commit="$MOCK_PUBLISHED_COMMIT" ;;
  *) commit="$MOCK_TAG_COMMIT" ;;
esac
[ -n "$commit" ] || exit 2
if [ -n "$MOCK_TAG_OBJECT" ]; then
  printf '%s\\t%s\\n' "$MOCK_TAG_OBJECT" "$4" "$commit" "$5"
else
  printf '%s\\t%s\\n' "$commit" "$4"
fi
`;

/** Simulates draft and published releases and keeps API calls off the network. */
export const MOCK_GH = `#!/bin/bash
set -euo pipefail
printf '%s\\n' "$*" >> "$MOCK_LOG"
for arg in "$@"; do
  if [ "$arg" = "--clobber" ] || [ "$arg" = "--cleanup-tag" ]; then
    echo "forbidden flag $arg" >&2
    exit 99
  fi
done
if [ "$1" = "api" ]; then
  [ "$2" = "--paginate" ] && [ "$3" = "repos/$GH_REPO/releases/321/assets?per_page=100" ] &&
    [ "$4" = "--jq" ] && [ "$5" = '.[].name | @json' ] || exit 96
  names=()
  for file in "$MOCK_DIR/assets"/*; do
    [ -f "$file" ] || continue
    names+=("\${file##*/}")
  done
  if [ "\${#names[@]}" -gt 0 ]; then
    jq -nr --args '$ARGS.positional[] | @json' "\${names[@]}"
  fi
  if [ -e "$MOCK_DIR/final-page" ]; then
    jq -Rsr '@json' "$MOCK_DIR/final-page"
  fi
  [ ! -e "$MOCK_DIR/asset-list-fails" ]
  exit 0
fi
if [ "\${1:-}" != "release" ]; then
  echo "unexpected gh command" >&2
  exit 97
fi
cmd="\${2:-}"
state="$(cat "$MOCK_DIR/state")"
case "$cmd" in
  view)
    if [ "$state" = "missing" ]; then
      echo "no release" >&2
      exit 1
    fi
    json=""
    for arg in "$@"; do
      if [ "$arg" = "isDraft" ]; then json=isDraft; fi
      if [ "$arg" = "databaseId" ]; then json=databaseId; fi
      if [ "$arg" = "isImmutable" ]; then json=isImmutable; fi
    done
    if [ "$json" = "isDraft" ]; then
      if [ "$state" = "draft" ]; then echo true; else echo false; fi
      exit 0
    fi
    if [ "$json" = "databaseId" ]; then
      echo 321
      exit 0
    fi
    if [ "$json" = "isImmutable" ]; then
      if [ "$MOCK_IMMUTABLE" = "unknown" ]; then exit 1; fi
      echo "$MOCK_IMMUTABLE"
      exit 0
    fi
    echo "unknown view" >&2
    exit 96
    ;;
  create)
    if [ -f "$MOCK_DIR/create-fails" ]; then
      echo draft > "$MOCK_DIR/state"
      echo "lost the create race" >&2
      exit 1
    fi
    if [ "$state" != "missing" ]; then
      echo "release exists" >&2
      exit 1
    fi
    draft=false
    verify=false
    for arg in "$@"; do
      [ "$arg" = "--draft" ] && draft=true
      [ "$arg" = "--verify-tag" ] && verify=true
      case "$arg" in
        *.zip|*.sha256)
          echo "asset attached at create" >&2
          exit 98
          ;;
      esac
    done
    if [ "$draft" != true ] || [ "$verify" != true ]; then
      echo "create must stay a draft until the tag is verified" >&2
      exit 95
    fi
    echo draft > "$MOCK_DIR/state"
    mkdir -p "$MOCK_DIR/assets"
    ;;
  upload)
    if [ "$state" = "missing" ]; then
      echo "no release" >&2
      exit 1
    fi
    shift 3
    mkdir -p "$MOCK_DIR/assets"
    for file in "$@"; do
      name="$(basename "$file")"
      if [ -e "$MOCK_DIR/assets/$name" ]; then
        echo "asset exists: $name" >&2
        exit 1
      fi
      cp "$file" "$MOCK_DIR/assets/$name"
    done
    ;;
  download)
    if [ "$state" = "missing" ]; then
      echo "no release" >&2
      exit 1
    fi
    shift 3
    dir=""
    patterns=()
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --dir) dir="$2" ;;
        --pattern) patterns+=("$2") ;;
        *) exit 96 ;;
      esac
      shift 2
    done
    mkdir -p "$dir"
    for file in "$MOCK_DIR/assets"/*; do
      [ -f "$file" ] || continue
      name="$(basename "$file")"
      for pattern in "\${patterns[@]}"; do
        if [[ "$name" == $pattern ]]; then
          cp "$file" "$dir/"
          break
        fi
      done
    done
    if [ "$state" = "published" ] && [ -e "$MOCK_DIR/download-fails" ]; then exit 1; fi
    ;;
  edit)
    found=false
    for arg in "$@"; do
      [ "$arg" = "--draft=false" ] && found=true
    done
    if [ "$found" != true ]; then
      echo "edit did not publish" >&2
      exit 94
    fi
    if [ "$state" = "missing" ]; then
      echo "no release" >&2
      exit 1
    fi
    echo published > "$MOCK_DIR/state"
    if [ -e "$MOCK_DIR/late-asset" ]; then
      cp "$MOCK_DIR/late-asset" "$MOCK_DIR/assets/operator-notes.txt"
    fi
    ;;
  delete)
    if [ -f "$MOCK_DIR/delete-fails" ]; then
      echo "cannot delete" >&2
      exit 1
    fi
    echo missing > "$MOCK_DIR/state"
    rm -rf "$MOCK_DIR/assets"
    mkdir -p "$MOCK_DIR/assets"
    ;;
  verify)
    if [ "$(cat "$MOCK_DIR/verify")" != ok ] || [ "$state" != "published" ]; then
      echo "no release attestation" >&2
      exit 1
    fi
    ;;
  verify-asset)
    file="\${4:-}"
    name="$(basename "$file")"
    if [ "$(cat "$MOCK_DIR/verify")" != ok ] || [ "$state" != "published" ]; then
      echo "no release attestation" >&2
      exit 1
    fi
    cmp -s "$file" "$MOCK_DIR/assets/$name"
    ;;
  *)
    echo "unknown release command $cmd" >&2
    exit 93
    ;;
esac
`;
