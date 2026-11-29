/**
 * 👻 The wallet's Ghost Mode worker: a Web Worker that holds the ghost key (inside the SDK's
 * WebAssembly), scans the chain for this wallet's notes and makes the proofs, so the page never
 * waits on a prover. The page talks to it through lib/ghost/client.ts with the messages in
 * lib/ghost/protocol.ts; nothing it answers holds a key or a note secret.
 *
 * It keeps its own SDK client, pinned to the chain the page is pinned to (id, genesis hash, prefix
 * and genesis clock), so a ghost transaction can't be made for another chain than the one the
 * wallet shows. It has no witnesses: a recipient's ghost address is the node's word (the page has
 * the payer confirm its fingerprint), and an unshield to a name is signed as the name.
 */
import { Client, Wallet, formatFang } from "@blockula/sdk";
import { GhostWallet, mergesNeeded, type GhostSent } from "@blockula/sdk/ghost";
import type { GhostCall, GhostChain, GhostIdentity, GhostReply, GhostSecret, PrivateBalance, PrivatePlan, PrivateRecipient, PrivateSent } from "./protocol";
import { IndexedDbNoteStore } from "./store";

const scope = self as unknown as { postMessage(message: GhostReply): void; onmessage: ((e: MessageEvent<GhostCall>) => void) | null };

const store = new IndexedDbNoteStore();

interface Session {
  ghost: GhostWallet;
  client: Client;
  chain: GhostChain;
  account: string;
  /** The ghost address (hex): a fresh secret must derive this very one. */
  address: string;
}
let session: Session | null = null;

function wipe(secret: GhostSecret) {
  (secret.kind === "passkey" ? secret.prf : secret.seed).fill(0);
}

/** The wallet's keys from `secret`, acting for `account` on `chain`. The secret's bytes are wiped once the keys exist. */
async function derive(chain: GhostChain, account: string, secret: GhostSecret): Promise<{ ghost: GhostWallet; client: Client }> {
  const client = new Client(chain.rpc, { chainId: chain.chainId, genesisHash: chain.genesisHash, ...(chain.prefix ? { prefix: chain.prefix } : {}), ...(chain.clock ? { genesisClock: chain.clock } : {}) });
  try {
    if (secret.kind === "passkey") {
      // The account key, which signs shields and the address's publication: the passkey's own
      // (an owner key on `account`, which the page already checked it may act for).
      const wallet = Wallet.fromPasskeyPrf(secret.prf, client);
      wallet.account = account;
      // A passkey wallet's ghost key is `fromPasskeyPrf`, NEVER `fromWallet`: the two derive
      // different keys (and addresses) from one passkey. `fromPasskeyPrf` is
      // BLAKE3-KDF("blockula ghost passkey v1", PRF output), apart from the account key's context
      // (docs/GHOST-MODE.md section 1); `fromWallet` would go through the account key's seed.
      // Notes sent to one can't be seen or spent with the other.
      return { ghost: await GhostWallet.fromPasskeyPrf(secret.prf, { client, wallet, store }), client };
    }
    // A browser-only key (test chains) has a plain seed, like the CLI's wallet: the same ghost key as `blockula ghost` for it.
    const wallet = Wallet.fromSeed(secret.seed.slice(), client);
    wallet.account = account;
    return { ghost: await GhostWallet.fromWallet(wallet, { store }), client };
  } finally {
    wipe(secret);
  }
}

function need(): Session {
  if (!session) throw new Error("Private FANG is locked. Unlock it first.");
  return session;
}

/**
 * Before anything is signed or proven: the keys again, from the secret of the passkey check the
 * page just ran. They must be the session's (the same ghost address), and they replace it, so what
 * signs is the key that check derived.
 */
async function refreshed(fresh: GhostSecret | undefined): Promise<Session> {
  const s = need();
  if (!fresh) throw new Error("This needs a fresh passkey check. Nothing was signed.");
  const next = await derive(s.chain, s.account, fresh);
  if (next.ghost.addressHex !== s.address) {
    next.ghost.close();
    throw new Error("That's a different passkey from the one your private FANG belongs to, so nothing was signed.");
  }
  s.ghost.close();
  session = { ...s, ...next };
  return session;
}

const sentOf = (s: GhostSent): PrivateSent => ({ kind: s.kind, id: s.id, summary: s.summary, height: s.height, fee: s.fee.toString(), proveMs: s.proveMs });

async function handle(call: GhostCall, progress: (text: string) => void): Promise<unknown> {
  switch (call.op) {
    case "open": {
      const next = await derive(call.chain, call.account, call.secret);
      session?.ghost.close();
      session = { ...next, chain: call.chain, account: call.account, address: next.ghost.addressHex };
      return { fingerprint: next.ghost.fingerprint, address: session.address } satisfies GhostIdentity;
    }
    case "close":
      session?.ghost.close();
      session = null;
      return null;
    case "balance": {
      const scan = await need().ghost.balance();
      return { balance: scan.balance.toString(), height: scan.height, notes: scan.notes.map((n) => ({ value: n.value.toString(), height: n.height, memo: n.memo })) } satisfies PrivateBalance;
    }
    case "lookup": {
      const found = await need().ghost.published(call.who);
      return found satisfies PrivateRecipient | null;
    }
    case "plan": {
      const { ghost, client } = need();
      const amount = BigInt(call.amount);
      const [pool, scan] = [await ghost.pool(), await ghost.balance()];
      let opensAccount = false;
      if (call.kind === "unshield") {
        const recipient = await client.recipient(call.to);
        opensAccount = (await client.account(recipient.address))?.exists === false;
      }
      const fee = opensAccount ? pool.feeNewAccount : pool.fee;
      const values = scan.notes.map((n) => n.value).filter((v) => v > 0n).sort((a, b) => (b > a ? 1 : b < a ? -1 : 0));
      const merges = mergesNeeded(values, amount + fee, pool.fee);
      if (merges === null) throw new Error(`You have ${formatFang(scan.balance)} private, and this takes ${formatFang(amount + fee)} (${formatFang(amount)} and the ${formatFang(fee)} fee).`);
      return { merges, fee: fee.toString(), totalFees: (BigInt(merges) * pool.fee + fee).toString(), opensAccount } satisfies PrivatePlan;
    }
    case "publish": {
      const { ghost } = await refreshed(call.fresh);
      progress("Publishing your private address…");
      const done = await ghost.publishAddress();
      return { kind: "publish", id: String(done?.id ?? ""), summary: String(done?.summary ?? "Published your private address"), height: Number.isSafeInteger(done?.height) ? done.height : undefined, fee: String(done?.fee ?? "0"), proveMs: 0 } satisfies PrivateSent;
    }
    case "shield": {
      const { ghost } = await refreshed(call.fresh);
      progress("Making the proof and sealing it into a block…");
      return sentOf(await ghost.shield(BigInt(call.amount)));
    }
    case "send":
    case "unshield": {
      const { ghost } = await refreshed(call.fresh);
      let step = 0;
      let steps = 1;
      const opts = {
        onPlan: (plan: { merges: number }) => {
          steps = plan.merges + 1;
          progress(steps > 1 ? `Making proof 1 of ${steps}…` : "Making the proof…");
        },
        onProven: () => {
          step += 1;
          progress(steps > 1 ? `Sealing step ${step} of ${steps} into a block…` : "Sealing into a block…");
        },
      };
      progress("Reading your notes…");
      // `send` is given the fingerprint the payer confirmed: the SDK compares it with the address
      // the node reports now, and pays nothing if they differ.
      const sent = call.op === "send" ? await ghost.send(call.to, BigInt(call.amount), { ...opts, memo: call.memo, fingerprint: call.fingerprint }) : await ghost.unshield(call.to, BigInt(call.amount), opts);
      return sent.map(sentOf);
    }
  }
}

// One call at a time, in order: a session swap never races a payment.
let queue: Promise<unknown> = Promise.resolve();
scope.onmessage = (e) => {
  const call = e.data;
  queue = queue.then(async () => {
    try {
      const value = await handle(call, (text) => scope.postMessage({ id: call.id, progress: text }));
      scope.postMessage({ id: call.id, ok: true, value });
    } catch (err) {
      // An error's name and message only: never an object that could carry a transaction's parts.
      const error = err instanceof Error ? { name: err.name, message: err.message } : { name: "Error", message: String(err) };
      scope.postMessage({ id: call.id, ok: false, error });
    } finally {
      if (call.fresh) wipe(call.fresh);
    }
  });
};
