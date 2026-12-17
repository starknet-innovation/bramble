#!/usr/bin/env bash
# Builds the Rust core (wallet-core's bramble-core, the dependency of mobile/core) for iOS and
# generates its Swift bindings.
#
#   mobile/ios/Generated/BrambleCoreFFI.xcframework   device (arm64) + simulator (arm64)
#   mobile/ios/Generated/Swift/BrambleCore.swift      UniFFI bindings compiled into the app
#
# Usage: mobile/scripts/build-core-ios.sh [release|debug]   (default: release)
# BRAMBLE_IOS_TARGETS (space-separated) narrows the targets; CI builds only the simulator slice.
set -euo pipefail

PROFILE="${1:-release}"
MOBILE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CORE_DIR="$MOBILE_DIR/core"
OUT_DIR="$MOBILE_DIR/ios/Generated"
read -r -a TARGETS <<<"${BRAMBLE_IOS_TARGETS:-aarch64-apple-ios aarch64-apple-ios-sim}"
CARGO_FLAGS=(--locked -p bramble-core --lib)
[[ "$PROFILE" == "release" ]] && CARGO_FLAGS+=(--release)

for target in "${TARGETS[@]}"; do
  rustup target list --installed | grep -qx "$target" || rustup target add "$target"
  (cd "$CORE_DIR" && IPHONEOS_DEPLOYMENT_TARGET=17.0 cargo build "${CARGO_FLAGS[@]}" --target "$target")
done

# Bindings come from the host build's metadata, so they match the exact source compiled above.
(cd "$CORE_DIR" && cargo build --locked -p bramble-core --lib)
rm -rf "$OUT_DIR" && mkdir -p "$OUT_DIR/Swift" "$OUT_DIR/headers"
# --no-format: otherwise uniffi runs any swiftformat on PATH, so output depends on the machine.
(cd "$CORE_DIR" && cargo run --locked --quiet --bin uniffi-bindgen -- \
  generate --no-format --library target/debug/libbramble_core.dylib --language swift \
  --out-dir "$OUT_DIR/bindings")

mv "$OUT_DIR/bindings/BrambleCore.swift" "$OUT_DIR/Swift/"
mv "$OUT_DIR/bindings/bramble_coreFFI.h" "$OUT_DIR/headers/"
# The XCFramework's module must be named after the header the Swift bindings import.
cat > "$OUT_DIR/headers/module.modulemap" <<'MAP'
module bramble_coreFFI {
    header "bramble_coreFFI.h"
    export *
}
MAP
rm -rf "$OUT_DIR/bindings"

xcframework_args=()
for target in "${TARGETS[@]}"; do
  xcframework_args+=(-library "$CORE_DIR/target/$target/$PROFILE/libbramble_core.a" -headers "$OUT_DIR/headers")
done
xcodebuild -create-xcframework "${xcframework_args[@]}" \
  -output "$OUT_DIR/BrambleCoreFFI.xcframework" >/dev/null

echo "iOS core ($PROFILE) -> $OUT_DIR"
