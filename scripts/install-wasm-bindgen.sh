#!/usr/bin/env bash
# Installs wasm-bindgen-cli, the glue generator for the Ghost Mode prover (node/ghost-wasm), as
# the project's release binary for x86_64 Linux, checked against the sha256 below. The version is
# the one node/ghost-wasm/Cargo.toml pins the library at (scripts/check-pins.sh holds VERSION to
# it): the two must match, or the glue doesn't fit the .wasm.
#
#   scripts/install-wasm-bindgen.sh <dir>     puts <dir>/wasm-bindgen there
#
# The release binary, not `cargo install`: it writes its own version string into the .wasm
# ("0.2.129 (165586f85)", where a cargo-installed one writes "0.2.129"), so the reference build
# (scripts/build-ghost-wasm.sh) is made with this one.
set -euo pipefail
VERSION=0.2.129
SHA256=82d12bb940e2d4e72e0d5605387fc1b8ca179044e012b620f0ce4e7440e8320e
dest=${1:?usage: scripts/install-wasm-bindgen.sh <dir>}
[ "$(uname -s)-$(uname -m)" = Linux-x86_64 ] || { echo "this installs the x86_64 Linux binary; this machine is $(uname -s) $(uname -m)" >&2; exit 1; }
name=wasm-bindgen-$VERSION-x86_64-unknown-linux-musl
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/wasm-bindgen.tgz" "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$VERSION/$name.tar.gz"
echo "$SHA256  $tmp/wasm-bindgen.tgz" | sha256sum -c - >&2
tar -xzf "$tmp/wasm-bindgen.tgz" -C "$tmp" "$name/wasm-bindgen"
mkdir -p "$dest"
install -m 755 "$tmp/$name/wasm-bindgen" "$dest/wasm-bindgen"
echo "wasm-bindgen $VERSION installed in $dest"
