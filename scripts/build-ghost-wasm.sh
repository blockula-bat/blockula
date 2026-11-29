#!/usr/bin/env bash
# Builds the Ghost Mode prover for wallets (node/ghost-wasm: blockula-ghost behind wasm-bindgen)
# and writes it where @blockula/sdk/ghost loads it from: sdk-ts/src/ghost-wasm/ (the .wasm, its
# JavaScript glue and types; `npm run build -w @blockula/sdk` copies them into dist/).
#
#   scripts/build-ghost-wasm.sh           build, write the files, print their sizes
#   scripts/build-ghost-wasm.sh --check   build, and fail if the committed .wasm isn't what came out
#   … --local                             build on this machine whatever it is (see below)
#
# The committed .wasm is the x86_64 Linux build: the repo's Rust toolchain there, the
# wasm32-unknown-unknown target, and wasm-bindgen-cli's release binary at the exact version
# node/ghost-wasm/Cargo.toml pins (scripts/install-wasm-bindgen.sh, by checksum). No wasm-opt: what
# rustc emits is what ships. It's built on a copy of the crates in a fixed directory
# (/tmp/blockula-ghost-wasm), so it gives the same bytes wherever the repo is, and CI's `--check`
# (ci.yml, node-engines) holds the committed files to it. The bytes do depend on the machine that
# compiles: rustc on macOS or on arm64 Linux orders the same code differently (cargo hashes the
# host into every symbol), and a cargo-installed wasm-bindgen writes another version string. So on any other machine this script runs the same build in the release's Rust image
# (scripts/reproduce-release.sh RELEASE_IMAGE, as linux/amd64; Docker, emulated on arm64: slow, a
# few minutes). `--local` builds here instead: fine for trying a change (the prover works the
# same), never for the files to commit.
set -euo pipefail
cd "$(dirname "$0")/.."
# The directory's real path: --remap-path-prefix below must match the paths cargo passes rustc.
cd "$(pwd -P)"

mode=build
local_build=
for arg in "$@"; do
  case $arg in
    --check) mode=check ;;
    --local) local_build=1 ;;
    *) echo "usage: scripts/build-ghost-wasm.sh [--check] [--local]" >&2; exit 2 ;;
  esac
done

if [ -z "$local_build" ] && [ "$(uname -s)-$(uname -m)" != Linux-x86_64 ]; then
  image=$(sed -nE 's/^RELEASE_IMAGE=//p' scripts/reproduce-release.sh)
  [ -n "$image" ] || { echo "scripts/reproduce-release.sh has no RELEASE_IMAGE" >&2; exit 1; }
  command -v docker >/dev/null || { echo "the committed .wasm is the x86_64 Linux build, and this machine is $(uname -s) $(uname -m): Docker is needed to make it here (or --local, for a build to try and not to commit)" >&2; exit 1; }
  flag=; [ "$mode" = check ] && flag=--check
  echo "building in $image as linux/amd64 (the reference build; emulated here, so slow)…" >&2
  exec docker run --rm --platform linux/amd64 -v "$PWD":/blockula -w /blockula "$image" \
    bash -c 'scripts/install-wasm-bindgen.sh /usr/local/bin >/dev/null && rustup target add wasm32-unknown-unknown >/dev/null 2>&1 && exec scripts/build-ghost-wasm.sh "$@"' build-ghost-wasm $flag
fi

crate=node/ghost-wasm
out=sdk-ts/src/ghost-wasm
name=blockula_ghost_wasm

want=$(sed -n 's/^wasm-bindgen = "=\(.*\)"$/\1/p' "$crate/Cargo.toml")
have=$(wasm-bindgen --version 2>/dev/null | awk '{print $2}' || true)
if [ "$have" != "$want" ]; then
  echo "wasm-bindgen-cli $want is needed (found: ${have:-none}): scripts/install-wasm-bindgen.sh <dir on PATH> on x86_64 Linux, or for --local, cargo install wasm-bindgen-cli --version $want --locked" >&2
  exit 1
fi
if ! rustup target list --installed | grep -qx wasm32-unknown-unknown; then
  echo "the wasm32 target is needed: rustup target add wasm32-unknown-unknown" >&2
  exit 1
fi

# The build runs on a copy of the two crates in one fixed directory, with its own cargo home and
# target directory and fixed flags. rustc's output depends on more than the sources: the absolute
# path of a crate outside the workspace (blockula-ghost is one) and the flags both reach the
# hashes it names and orders things by, so two builds in different directories can differ in the
# order of a few constants. From here every absolute path and flag is the same on every machine.
# The paths in panic messages are remapped as well (/blockula, /cargo).
work=/tmp/blockula-ghost-wasm
mkdir -p "$work"
rm -rf "$work/node" "$work/target"
mkdir -p "$work/node"
tar -C node --exclude ./ghost/target --exclude ./ghost-wasm/target -cf - ghost ghost-wasm | tar -C "$work/node" -xf -
cp rust-toolchain.toml "$work/"
# Nothing from the environment that could change the flags or where things are built.
unset CARGO_ENCODED_RUSTFLAGS CARGO_BUILD_RUSTFLAGS CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS CARGO_BUILD_TARGET \
  CARGO_TARGET_DIR CARGO_BUILD_TARGET_DIR RUSTC RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER CARGO_BUILD_RUSTC_WRAPPER CARGO_INCREMENTAL
for v in $(compgen -e | grep -E '^CARGO_PROFILE_' || true); do unset "$v"; done
real=$(cd "$work" && pwd -P)
target=$real/target
# GHOST_WASM_RUSTFLAGS adds flags for an experiment (its bytes are then another build's).
(
  cd "$real"
  export CARGO_HOME="$real/cargo"
  export RUSTFLAGS="--remap-path-prefix=$real=/blockula --remap-path-prefix=$real/cargo=/cargo${GHOST_WASM_RUSTFLAGS:+ $GHOST_WASM_RUSTFLAGS}"
  cargo build --manifest-path "$crate/Cargo.toml" --release --locked --target wasm32-unknown-unknown --target-dir "$target"
)

built=$(mktemp -d)
trap 'rm -rf "$built"' EXIT
wasm-bindgen --target web --out-dir "$built" --out-name "$name" "$target/wasm32-unknown-unknown/release/$name.wasm"

if [ "$mode" = check ]; then
  for f in "${name}_bg.wasm" "$name.js" "$name.d.ts"; do
    cmp -s "$built/$f" "$out/$f" || { echo "$out/$f isn't what this build makes: run scripts/build-ghost-wasm.sh and commit the result${local_build:+ (a --local build never matches unless this is x86_64 Linux with the release wasm-bindgen)}" >&2; exit 1; }
  done
  echo "$out is current"
  exit 0
fi

mkdir -p "$out"
cp "$built/${name}_bg.wasm" "$built/$name.js" "$built/$name.d.ts" "$built/${name}_bg.wasm.d.ts" "$out/"

size() { wc -c < "$1" | tr -d ' '; }
gz() { gzip -9 -c "$1" | wc -c | tr -d ' '; }
echo "wasm:    $(size "$out/${name}_bg.wasm") bytes raw, $(gz "$out/${name}_bg.wasm") gzipped"
echo "JS glue: $(size "$out/$name.js") bytes raw, $(gz "$out/$name.js") gzipped"
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
echo "sha256:  $(sha256 "$out/${name}_bg.wasm" | awk '{print $1}')"
