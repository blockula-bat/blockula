/**
 * 👻 What the page and the ghost worker (lib/ghost/worker.ts) say to each other. Type-only apart
 * from nothing: both sides import it, and neither a key nor a note secret is ever in an answer.
 *
 * The only secret that crosses is the one the worker derives its keys from, page to worker: a
 * passkey's PRF output, or a browser-only key's seed (test chains). Its buffer is transferred, so
 * the page's copy is gone once it's posted.
 */

/** The chain the worker's client is pinned to: the page's own pin, complete (lib/chain.ts). */
export interface GhostChain {
  rpc: string;
  chainId: string;
  genesisHash: string;
  prefix?: string;
  /** The chain's genesis clock, when the page knows it: it bounds the height a tx is made against. */
  clock?: { createdAtMs: number; blockTimeMs: number };
}

/**
 * What the worker derives the wallet's keys from.
 * - `passkey`: the PRF output. The ghost key is `GhostWallet.fromPasskeyPrf` (never `fromWallet`).
 * - `local`: a browser-only key's seed. The ghost key is `GhostWallet.fromWallet`, the CLI's for that seed.
 */
export type GhostSecret = { kind: "passkey"; prf: Uint8Array } | { kind: "local"; seed: Uint8Array };

/** One of the wallet's unspent notes, for display. `memo` is its sender's text. */
export interface PrivateNote {
  value: string;
  height: number;
  memo: string;
}

export interface PrivateBalance {
  /** Drops, as a string. */
  balance: string;
  notes: PrivateNote[];
  /** The block it's as of. */
  height: number;
}

/** The session's public side: the address fingerprint to read out, and the address (hex) to compare with the published one. */
export interface GhostIdentity {
  fingerprint: string;
  address: string;
}

/** An account's published address as the node reports it, its fingerprint computed in the worker from the bytes. */
export interface PrivateRecipient {
  recipient: string;
  fingerprint: string;
  address: string;
}

/** What a payment will take, before anything is proven. */
export interface PrivatePlan {
  /** Merges first (one action spends at most two notes), then the payment. */
  merges: number;
  fee: string;
  totalFees: string;
  /** An unshield only: it opens the recipient's account. */
  opensAccount?: boolean;
}

/** One transaction that was made. */
export interface PrivateSent {
  kind: "shield" | "merge" | "send" | "unshield" | "publish";
  id: string;
  summary: string;
  height?: number;
  fee: string;
  proveMs: number;
}

/** Every `amount` is drops as a decimal string (never FANG: the worker passes the SDK a bigint). */
export type GhostRequest =
  | { op: "open"; chain: GhostChain; account: string; secret: GhostSecret }
  | { op: "close" }
  | { op: "balance" }
  | { op: "lookup"; who: string }
  | { op: "plan"; kind: "send" | "unshield"; to: string; amount: string }
  | { op: "publish" }
  | { op: "shield"; amount: string }
  | { op: "send"; to: string; amount: string; memo: string; fingerprint: string }
  | { op: "unshield"; to: string; amount: string };

/** Ops that sign or prove carry a fresh secret (the passkey check right before): the worker re-derives from it and refuses another key. */
export type GhostCall = GhostRequest & { id: number; fresh?: GhostSecret };

export type GhostReply =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: { name: string; message: string } }
  /** While a payment runs: what it's doing now, in a few words. */
  | { id: number; progress: string };
