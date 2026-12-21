#!/usr/bin/env bash
# Builds the Rust core (wallet-core's bramble-core, the dependency of mobile/core) for Android
# and generates its Kotlin bindings.
#
#   mobile/android/app/src/main/jniLibs/<abi>/libbramble_core.so
#   mobile/android/app/build/generated/uniffi/org/bramble/core/bramble_core.kt (UniFFI names it after the crate)
#
# Requires the Android NDK (ANDROID_NDK_HOME) and `cargo install cargo-ndk --version 4.1.2 --locked`.
# Usage: mobile/scripts/build-core-android.sh [release|debug]   (default: release)
# BRAMBLE_ANDROID_ABIS (space-separated) narrows the ABIs; CI builds only the emulator's x86_64.
set -euo pipefail

PROFILE="${1:-release}"
MOBILE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CORE_DIR="$MOBILE_DIR/core"
APP_DIR="$MOBILE_DIR/android/app"
read -r -a ABIS <<<"${BRAMBLE_ANDROID_ABIS:-arm64-v8a x86_64}"
CARGO_FLAGS=(--locked -p bramble-core --lib)
[[ "$PROFILE" == "release" ]] && CARGO_FLAGS+=(--release)

: "${ANDROID_NDK_HOME:?set ANDROID_NDK_HOME to an installed NDK}"
command -v cargo-ndk >/dev/null || { echo "cargo-ndk is required" >&2; exit 1; }
rustup target add aarch64-linux-android x86_64-linux-android >/dev/null

ndk_args=()
for abi in "${ABIS[@]}"; do ndk_args+=(-t "$abi"); done
# cargo-ndk resolves `-p` among workspace members only, and bramble-core is a dependency: name the
# shell's manifest so it skips that lookup.
(cd "$CORE_DIR" && cargo ndk "${ndk_args[@]}" --platform 28 -o "$APP_DIR/src/main/jniLibs" \
  --manifest-path "$CORE_DIR/Cargo.toml" build "${CARGO_FLAGS[@]}")

(cd "$CORE_DIR" && cargo build --locked -p bramble-core --lib)
rm -rf "$APP_DIR/build/generated/uniffi"
# --no-format: otherwise uniffi runs any ktlint on PATH over the generated file, which takes minutes.
(cd "$CORE_DIR" && cargo run --locked --quiet --bin uniffi-bindgen -- \
  generate --no-format --library target/debug/libbramble_core.dylib --language kotlin \
  --out-dir "$APP_DIR/build/generated/uniffi")

echo "Android core ($PROFILE) -> $APP_DIR"
