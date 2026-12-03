#!/usr/bin/env bash
# Tests scripts/release-key-ceremony.sh in its dry-run mode (--test-key: a throwaway key), with a
# real `blockula`: the key file is the owner's alone, the output names the key id and never the
# seed, an existing key file is never overwritten, and --check tells a copy from another key.
#   BLOCKULA_BIN=node/target/release/blockula bash scripts/test-release-key-ceremony.sh
# Nothing here prints a key file: the seed is compared, never shown.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
ROOT=$PWD
CEREMONY=$ROOT/scripts/release-key-ceremony.sh
BIN=${BLOCKULA_BIN:-$ROOT/node/target/release/blockula}
case $BIN in /*) ;; *) BIN=$ROOT/$BIN ;; esac
[ -x "$BIN" ] || { echo "✗ No blockula at $BIN: cargo build --release --locked --manifest-path node/Cargo.toml (or set BLOCKULA_BIN)" >&2; exit 1; }
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
pass=0
fail() { echo "✗ $*" >&2; exit 1; }
ok() { pass=$((pass + 1)); echo "✓ $1"; }
mode() { stat -c %a "$1" 2> /dev/null || stat -f %Lp "$1"; }
# seed_of FILE: the seed in a keygen file (for comparisons only; never echoed).
seed_of() { sed -E 's/.*"seed":"([0-9a-f]{64})".*/\1/' "$1"; }
# leaks FILE TEXT…: fails if any of the texts holds FILE's seed.
no_seed_in() {
  local seed
  seed=$(seed_of "$1"); shift
  [[ $seed =~ ^[0-9a-f]{64}$ ]] || fail "couldn't read the throwaway key's seed to compare against"
  for f in "$@"; do
    if grep -qF -- "$seed" "$f"; then fail "the ceremony's output holds the seed ($f)"; fi
  done
}

# ---- the dry run, into a directory (the "drive") ----
mkdir "$T/drive-a" "$T/drive-b"
"$CEREMONY" --test-key --out "$T/drive-a" --bin "$BIN" > "$T/out" 2> "$T/err" || fail "the dry run failed: $(cat "$T/err")"
KEY=$T/drive-a/release-key.json
[ -f "$KEY" ] || fail "no key file at $KEY"
[ "$(mode "$KEY")" = 600 ] || fail "the key file has mode $(mode "$KEY"), not 600"
ok "the key file is written with mode 600"
ID=$("$BIN" release keyid --key "$KEY")
[[ $ID =~ ^[0-9a-f]{64}$ ]] || fail "release keyid printed '$ID'"
grep -qxF "Release key id: $ID" "$T/out" || fail "the output doesn't state the key id: $(cat "$T/out")"
ok "the output states the key id"
no_seed_in "$KEY" "$T/out" "$T/err"
if grep -qE '"seed"|"address"' "$T/out" "$T/err"; then fail "the output holds part of the key file"; fi
# Nothing 64-hex in the output but the key id, the binary's SHA-256 and the test file's zeros.
others=$(grep -oE '[0-9a-f]{64}' "$T/out" "$T/err" | cut -d: -f2 | sort -u | grep -vxF "$ID" | grep -vxF "$(printf '0%.0s' $(seq 64))" || true)
bin_sha=$(if command -v sha256sum > /dev/null; then sha256sum "$BIN"; else shasum -a 256 "$BIN"; fi | cut -d' ' -f1)
[ -z "$others" ] || [ "$others" = "$bin_sha" ] || fail "the output holds 64-hex values that are neither the key id nor the binary's SHA-256"
ok "the output never holds the seed (or any other secret-sized value)"
# The embed edits it prints are the ones scripts/check-release-key-ids.sh looks for.
for line in "pub const BUILTIN_KEY_ID: &str = \"$ID\";" "BUILTIN_KEY_ID=\"$ID\"" "export const RELEASE_KEY_ID = \"$ID\";" "\`$ID\`" "scripts/check-release-key-ids.sh" "--check <second drive>/release-key.json --key-id $ID"; do
  grep -qF -- "$line" "$T/out" || fail "the output lacks: $line"
done
grep -q "DRY RUN" "$T/out" || fail "the dry run doesn't say it's one"
ok "the output gives the embed edits, the copy check and says it's a dry run"
# The revocation statement it signed while the key was at hand: the two lines, by this key.
[ "$(cat "$T/drive-a/revocation.txt")" = "# blockula-release-key-revocation
revoked $ID" ] || fail "revocation.txt isn't the two-line statement for $ID"
"$BIN" release verify --revocation "$T/drive-a/revocation.txt" --revocation-sig "$T/drive-a/revocation.txt.sig" > "$T/rev" 2>&1 || fail "the revocation statement doesn't verify: $(cat "$T/rev")"
grep -qF "revokes release key $ID" "$T/rev" || fail "the revocation statement revokes another key"
[ "$(mode "$T/drive-a/revocation.txt")$(mode "$T/drive-a/revocation.txt.sig")" = 600600 ] || fail "the revocation statement isn't mode 600"
no_seed_in "$KEY" "$T/drive-a/revocation.txt" "$T/drive-a/revocation.txt.sig"
ok "the key's revocation statement is signed and left beside it"
[ "$(ls -A "$T/drive-a" | sort | tr '\n' ' ')" = "release-key.json revocation.txt revocation.txt.sig " ] || fail "the ceremony left other files on the drive: $(ls -A "$T/drive-a")"
ok "nothing but the key file and its revocation statement is left on the drive"

# ---- an existing key file is never overwritten ----
before=$(cksum < "$KEY")
if "$CEREMONY" --test-key --out "$T/drive-a" --bin "$BIN" > "$T/out2" 2>&1; then fail "a second run over an existing key file succeeded"; fi
grep -qF "exists already: a key is never overwritten" "$T/out2" || fail "refused for another reason: $(cat "$T/out2")"
[ "$(cksum < "$KEY")" = "$before" ] || fail "the refused run changed the key file"
ln -s "$T/nowhere" "$T/drive-b/release-key.json"
if "$CEREMONY" --test-key --out "$T/drive-b" --bin "$BIN" > "$T/out2" 2>&1; then fail "the ceremony wrote through a dangling symlink"; fi
[ ! -e "$T/nowhere" ] || fail "the ceremony wrote through a symlink"
rm "$T/drive-b/release-key.json"
echo stale > "$T/drive-b/revocation.txt"
if "$CEREMONY" --test-key --out "$T/drive-b" --bin "$BIN" > "$T/out2" 2>&1; then fail "the ceremony ran over an existing revocation.txt"; fi
[ ! -e "$T/drive-b/release-key.json" ] || fail "a key was generated although revocation.txt existed"
rm "$T/drive-b/revocation.txt"
ok "an existing key file (or a symlink in its place) is refused, untouched"

# ---- bad arguments ----
refuses() {
  local what=$1 pattern=$2; shift 2
  if "$CEREMONY" "$@" > "$T/out2" 2>&1; then fail "$what: accepted"; fi
  grep -qF -- "$pattern" "$T/out2" || fail "$what: refused for another reason: $(cat "$T/out2")"
}
refuses "--out a directory that doesn't exist" "isn't an existing directory" --test-key --out "$T/not-mounted" --bin "$BIN"
[ ! -e "$T/not-mounted" ] || fail "the ceremony created --out"
refuses "no --out and no --test-key" "give --out" --bin "$BIN"
refuses "a --name with a path" "is a file name" --test-key --out "$T/drive-b" --name ../key.json --bin "$BIN"
refuses "no blockula" "no blockula to run" --test-key --bin "$T/no-such-blockula"
refuses "--check without --key-id" "--check needs --key-id" --check "$KEY" --bin "$BIN"
ok "bad arguments are refused (a missing drive isn't created)"

# ---- the second copy, and a key that isn't one ----
# (--check handles the real key, so it wants the machine offline too: --allow-network here.)
cp -p "$KEY" "$T/drive-a/revocation.txt" "$T/drive-a/revocation.txt.sig" "$T/drive-b/"
"$CEREMONY" --check "$T/drive-b/release-key.json" --key-id "$ID" --allow-network --bin "$BIN" > "$T/out3" 2> "$T/err3" || fail "--check refused a true copy: $(cat "$T/err3")"
grep -qF "is a working copy of release key $ID" "$T/out3" || fail "--check didn't confirm the copy"
grep -qF "revocation.txt is a revocation of $ID" "$T/out3" || fail "--check didn't check the copy's revocation statement"
no_seed_in "$KEY" "$T/out3" "$T/err3"
ok "--check confirms a copy by key id and by signing with it, without showing the seed"
mkdir "$T/other"
"$CEREMONY" --test-key --out "$T/other" --name other-key.json --bin "$BIN" > /dev/null 2>&1 || fail "a second dry run (another name) failed"
refuses "--check of another key" "this isn't a copy of the release key" --check "$T/other/other-key.json" --key-id "$ID" --allow-network --bin "$BIN"
no_seed_in "$T/other/other-key.json" "$T/out2"
cp "$T/other/revocation.txt" "$T/other/revocation.txt.sig" "$T/drive-b/"
refuses "--check beside another key's revocation statement" "revokes another key" --check "$T/drive-b/release-key.json" --key-id "$ID" --allow-network --bin "$BIN"
cp -p "$T/drive-a/revocation.txt" "$T/drive-a/revocation.txt.sig" "$T/drive-b/"
chmod 644 "$T/drive-b/release-key.json"
refuses "--check of a copy others can read" "not 600" --check "$T/drive-b/release-key.json" --key-id "$ID" --allow-network --bin "$BIN"
printf '{"address":"x","seed":"zz"}\n' > "$T/drive-b/damaged.json"
refuses "--check of a damaged copy" "couldn't read the key id" --check "$T/drive-b/damaged.json" --key-id "$ID" --allow-network --bin "$BIN"
ok "--check refuses another key, a readable-by-others copy and a damaged one"

# ---- the dry run with no --out: a temporary directory, removed ----
"$CEREMONY" --test-key --bin "$BIN" > "$T/out4" 2>&1 || fail "the dry run without --out failed: $(cat "$T/out4")"
tmpkey=$(sed -n 's/^── 3\. Generating the key into //p' "$T/out4")
[ -n "$tmpkey" ] && [ ! -e "$tmpkey" ] || fail "the dry run without --out left its key behind ($tmpkey)"
ok "the dry run without --out removes its throwaway key"

# ---- the real mode refuses a machine that's online (as this one is, where it has a network) ----
mkdir "$T/real"
if "$CEREMONY" --out "$T/real" --name real.json --bin "$BIN" > "$T/out5" 2>&1; then
  grep -qF "no network interface looks up" "$T/out5" || fail "the real mode ran without its network check"
  ok "the real mode on a machine with no network: runs"
else
  grep -qF "a network interface looks up" "$T/out5" || fail "the real mode refused for another reason: $(cat "$T/out5")"
  [ ! -e "$T/real/real.json" ] || fail "the real mode generated a key although the machine is online"
  ok "the real mode on a machine that's online: refused before any key is generated"
  "$CEREMONY" --out "$T/real" --name real.json --allow-network --bin "$BIN" > "$T/out5" 2>&1 || fail "--allow-network didn't go on: $(cat "$T/out5")"
  grep -qF "you passed --allow-network" "$T/out5" || fail "--allow-network didn't warn"
  no_seed_in "$T/real/real.json" "$T/out5"
  ok "--allow-network goes on, with a warning"
fi

echo "✓ release key ceremony: $pass cases"
