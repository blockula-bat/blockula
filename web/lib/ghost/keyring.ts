/**
 * 👻 The hand-off of a wallet's root secret from an unlock to the ghost worker.
 *
 * A passkey wallet's Ghost Mode key is derived from the passkey's PRF output
 * (`GhostWallet.fromPasskeyPrf`), which the account wallet doesn't keep. So the places that see
 * that output (lib/keys.ts: creating a passkey, unlocking, the check before a spend) offer it
 * here, and the ghost provider (lib/ghost/context.tsx) takes it once it knows the chain has Ghost
 * Mode on, and hands it to the worker. Nothing else reads it: one offer is kept, in memory, until
 * it's taken, replaced or dropped (when the chain has no Ghost Mode, and on lock), and its bytes
 * are wiped then. It's never stored.
 */
let offered: { keyId: string; prf: Uint8Array } | null = null;

/** Keeps a copy of `prf` for the wallet whose key id is `keyId`, replacing any earlier offer. */
export function offerPasskeyPrf(keyId: string, prf: Uint8Array) {
  dropPasskeyPrf();
  offered = { keyId, prf: prf.slice() };
}

/** The offered PRF output for this key, once: the caller owns (and wipes, or transfers) it. */
export function takePasskeyPrf(keyId: string): Uint8Array | null {
  if (!offered || offered.keyId !== keyId) return null;
  const { prf } = offered;
  offered = null;
  return prf;
}

/** Wipes whatever was offered. */
export function dropPasskeyPrf() {
  offered?.prf.fill(0);
  offered = null;
}
