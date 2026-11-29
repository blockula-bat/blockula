// Browser-only: passkey-backed Blockula wallets via the WebAuthn PRF extension.
//
// The passkey (Face ID / Touch ID / security key) produces a symmetric PRF secret,
// which deterministically derives the ML-DSA-65 wallet key. Same passkey → same wallet
// on every synced device, with no seed phrase. The passkey's own P-256 signature is never
// used on-chain, so the account stays quantum-safe.

import { Client, Wallet } from "./index.js";

const PRF_SALT = new TextEncoder().encode("blockula/wallet/v1");

/**
 * The WebAuthn relying-party id. Passkeys (and so wallets) are bound to it: a wallet created
 * under one rpId can't be unlocked under another. Pin it to your production domain; it must be
 * the page's hostname or a registrable parent of it.
 */
function rpId(explicit?: string) {
  return explicit ?? location.hostname;
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

function walletFrom(cred: PublicKeyCredential | null, prf: Uint8Array, client?: Client) {
  const wallet = Wallet.fromPasskeyPrf(prf, client);
  if (cred) wallet.credentialId = new Uint8Array(cred.rawId);
  return wallet;
}

async function prfFromCredential(cred: PublicKeyCredential | null): Promise<Uint8Array> {
  const ext = cred?.getClientExtensionResults() as PrfResults | undefined;
  const first = ext?.prf?.results?.first;
  if (!first) {
    throw new Error("This passkey provider doesn't support the PRF extension. Try iCloud Keychain, Google Password Manager or 1Password.");
  }
  return new Uint8Array(first);
}

/**
 * A passkey wallet and the PRF output it came from. The output is the root secret of everything
 * the passkey derives: the account key (`Wallet.fromPasskeyPrf`) and, under a context of its own,
 * the Ghost Mode key (`GhostWallet.fromPasskeyPrf` in `@blockula/sdk/ghost`, which a passkey
 * wallet must use: `GhostWallet.fromWallet` would give another key). Hand it to whatever derives
 * from it and wipe it (`prfOutput.fill(0)`); never store or log it.
 */
export interface PasskeyKeys {
  wallet: Wallet;
  prfOutput: Uint8Array;
}

/** `createPasskeyWallet`, with the PRF output the wallet was derived from (`PasskeyKeys`). */
export async function createPasskeyKeys(opts: { username: string; client?: Client; rpName?: string; rpId?: string }): Promise<PasskeyKeys> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { id: rpId(opts.rpId), name: opts.rpName ?? "Blockula" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: opts.username, displayName: opts.username },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -8 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;

  // Some authenticators only return PRF output on get(), not create(). Only retry with get()
  // when the authenticator said PRF is enabled, so PRF-less providers fail fast with one prompt.
  const ext = cred?.getClientExtensionResults() as PrfResults | undefined;
  if (!ext?.prf?.results?.first && ext?.prf?.enabled) return unlockPasskeyKeys({ client: opts.client, rpId: opts.rpId, credentialId: cred ? new Uint8Array(cred.rawId) : undefined });
  const prfOutput = ext?.prf?.results?.first ? new Uint8Array(ext.prf.results.first) : await prfFromCredential(cred);
  return { wallet: walletFrom(cred, prfOutput, opts.client), prfOutput };
}

/** `unlockPasskeyWallet`, with the PRF output the wallet was derived from (`PasskeyKeys`). */
export async function unlockPasskeyKeys(opts: { client?: Client; credentialId?: Uint8Array; rpId?: string } = {}): Promise<PasskeyKeys> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      rpId: rpId(opts.rpId),
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      userVerification: "required",
      allowCredentials: opts.credentialId ? [{ type: "public-key", id: opts.credentialId as BufferSource }] : [],
      extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const prfOutput = await prfFromCredential(cred);
  return { wallet: walletFrom(cred, prfOutput, opts.client), prfOutput };
}

/** Create a new passkey and the wallet it unlocks. */
export async function createPasskeyWallet(opts: { username: string; client?: Client; rpName?: string; rpId?: string }): Promise<Wallet> {
  const keys = await createPasskeyKeys(opts);
  keys.prfOutput.fill(0);
  return keys.wallet;
}

/** Unlock an existing passkey wallet (shows the OS passkey picker). */
export async function unlockPasskeyWallet(opts: { client?: Client; credentialId?: Uint8Array; rpId?: string } = {}): Promise<Wallet> {
  const keys = await unlockPasskeyKeys(opts);
  keys.prfOutput.fill(0);
  return keys.wallet;
}
