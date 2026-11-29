"use client";

/**
 * 👻 Private FANG (Ghost Mode) for the wallet's pages: whether this chain has it on, the unlocked
 * wallet's private balance, and the four things a person does with it (publish an address, make
 * FANG private, send it privately, make it public again).
 *
 * It's live only when the node's `/api/ghost` says `active: true` on a chain that isn't mainnet
 * (lib/ghost/status.ts). Anywhere else `state` is "off": pages show `GHOST_OFF` and no private
 * balance or controls, and nothing here starts the worker or keeps a secret.
 *
 * The ghost key lives in a Web Worker (lib/ghost/worker.ts), where proofs are made. It's derived
 * from the passkey's PRF output, handed over at unlock (lib/ghost/keyring.ts), and derived again
 * from a fresh passkey check before every transaction, like every other spend in this wallet.
 */
import { ApiError } from "@blockula/sdk";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MAINNET_CHAIN_ID } from "../config";
import { reverifyPasskeyKeys } from "../keys";
import { useWallet } from "../wallet";
import { GhostWorker } from "./client";
import { dropPasskeyPrf, takePasskeyPrf } from "./keyring";
import type { GhostChain, GhostIdentity, GhostSecret, PrivateBalance, PrivatePlan, PrivateRecipient, PrivateSent } from "./protocol";
import { ghostInfo, ghostLive, type GhostInfo } from "./status";

type Progress = (text: string) => void;

export interface Ghost {
  /** "checking" until the node has answered, "off" where private transfers aren't enabled, else "live". */
  state: "checking" | "off" | "live";
  /** The pool's public numbers, when live. */
  info: GhostInfo | null;
  /** Live, a wallet is unlocked, and its private side isn't open yet: `unlock()` asks the passkey. */
  locked: boolean;
  opening: boolean;
  /** The wallet's private address fingerprint (and address), once open. */
  identity: GhostIdentity | null;
  /** The private balance and notes, once scanned. */
  balance: PrivateBalance | null;
  /** This key may publish, shield and spend: an owner key of the account. An agent's budget (a session key) never can. */
  canSpend: boolean;
  /** Whether the account's published private address is this wallet's ("on"), another key's ("other"), or none ("off"). */
  receiving: "unknown" | "off" | "on" | "other";
  /** Whether the one-line warning was dismissed in this browser. */
  warned: boolean;
  dismissWarning: () => void;
  error: string | null;
  unlock: () => Promise<void>;
  refresh: () => Promise<void>;
  lookup: (who: string) => Promise<PrivateRecipient | null>;
  plan: (kind: "send" | "unshield", to: string, amount: string) => Promise<PrivatePlan>;
  publish: (onProgress?: Progress) => Promise<PrivateSent>;
  shield: (amount: string, onProgress?: Progress) => Promise<PrivateSent>;
  send: (to: string, amount: string, opts: { memo: string; fingerprint: string }, onProgress?: Progress) => Promise<PrivateSent[]>;
  unshield: (to: string, amount: string, onProgress?: Progress) => Promise<PrivateSent[]>;
}

const GhostCtx = createContext<Ghost | null>(null);
const WARNED = "blockula.ghost.warned";

export function GhostProvider({ children }: { children: ReactNode }) {
  const { client, wallet, hint, account, status, refresh: refreshAccount } = useWallet();
  const worker = useMemo(() => new GhostWorker(), []);
  const [info, setInfo] = useState<GhostInfo | null>(null);
  const [answered, setAnswered] = useState(false);
  const [identity, setIdentity] = useState<GhostIdentity | null>(null);
  const [opening, setOpening] = useState(false);
  const [balance, setBalance] = useState<PrivateBalance | null>(null);
  const [receiving, setReceiving] = useState<Ghost["receiving"]>("unknown");
  const [warned, setWarned] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const chainId = status?.chain_id;
  const live = ghostLive(info, chainId, MAINNET_CHAIN_ID);
  const state: Ghost["state"] = !answered || !chainId ? "checking" : live ? "live" : "off";
  const acting = wallet && hint?.account ? `${wallet.keyId} ${hint.account}` : null;

  useEffect(() => {
    try {
      setWarned(localStorage.getItem(WARNED) === "1");
    } catch {
      setWarned(false);
    }
  }, []);
  const dismissWarning = useCallback(() => {
    setWarned(true);
    try {
      localStorage.setItem(WARNED, "1");
    } catch {
      /* this visit only */
    }
  }, []);

  // The pool, from the node: every few seconds while it's on (a new leaf means a new scan), rarely
  // while it's off, and never again from a node that doesn't serve it.
  const known = !!chainId;
  useEffect(() => {
    if (!known) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let next = 4000;
      try {
        const g = ghostInfo(await client.ghost());
        if (!alive) return;
        setInfo(g);
        setAnswered(true);
        if (!g?.active) next = 60_000;
      } catch (e) {
        if (!alive) return;
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
          // A node without Ghost Mode (404): that's the answer for this visit.
          setInfo(null);
          setAnswered(true);
          return;
        }
        next = 10_000;
      }
      timer = setTimeout(read, next);
    };
    read();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [client, known]);

  // Where there's no Ghost Mode, the secret an unlock offered is never needed: wipe it.
  useEffect(() => {
    if (state === "off") dropPasskeyPrf();
  }, [state, acting]);

  const chainOf = useCallback(async (): Promise<GhostChain> => {
    const { chainId: id, genesisHash, prefix } = client.pin;
    if (!id || !genesisHash) throw new Error("The wallet doesn't know its chain yet. Try again in a moment.");
    return { rpc: client.rpc, chainId: id, genesisHash, prefix, clock: await client.signingClock() };
  }, [client]);

  const open = useCallback(
    async (secret: GhostSecret) => {
      if (!wallet || !hint?.account) throw new Error("Unlock your wallet first.");
      setOpening(true);
      try {
        const id = await worker.call<GhostIdentity>({ op: "open", chain: await chainOf(), account: hint.account, secret });
        setIdentity(id);
        setError(null);
      } finally {
        setOpening(false);
      }
    },
    [wallet, hint?.account, worker, chainOf],
  );

  /** A secret from a check made now: the passkey's fresh answer, or a browser-only key's seed. */
  const freshSecret = useCallback(
    async (onProgress?: Progress): Promise<GhostSecret> => {
      if (!wallet || !hint) throw new Error("Unlock your wallet first.");
      if (hint.kind !== "passkey") return { kind: "local", seed: wallet.seed.slice() };
      onProgress?.("Waiting for your passkey…");
      const { prf } = await reverifyPasskeyKeys(wallet, hint);
      return { kind: "passkey", prf };
    },
    [wallet, hint],
  );

  // A wallet locked, forgotten or switched to another account: the worker's keys go with it.
  const openFor = useRef<string | null>(null);
  useEffect(() => {
    if (openFor.current === acting) return;
    if (openFor.current !== null) {
      worker.call({ op: "close" }).catch(() => undefined);
      setIdentity(null);
      setBalance(null);
      setReceiving("unknown");
    }
    openFor.current = acting;
    if (!acting) dropPasskeyPrf();
  }, [acting, worker]);
  useEffect(() => () => worker.stop(), [worker]);

  // Live and unlocked: open the private side with what the unlock handed over, without a second prompt.
  useEffect(() => {
    if (state !== "live" || !wallet || !hint?.account || identity || opening) return;
    const secret: GhostSecret | null = hint.kind === "passkey" ? ((prf) => (prf ? { kind: "passkey", prf } : null))(takePasskeyPrf(wallet.keyId)) : { kind: "local", seed: wallet.seed.slice() };
    if (secret) open(secret).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    // `opening` isn't a dependency: a failed open isn't retried in a loop; `unlock()` is the way back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, wallet, hint?.account, hint?.kind, identity, open]);

  const scanning = useRef(false);
  const refresh = useCallback(async () => {
    if (!identity || scanning.current) return;
    scanning.current = true;
    try {
      setBalance(await worker.call<PrivateBalance>({ op: "balance" }));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      scanning.current = false;
    }
  }, [identity, worker]);

  // Scan when the private side opens and whenever the tree grows.
  const leaves = live ? info.frontierSize : null;
  useEffect(() => {
    if (identity && leaves !== null) refresh();
  }, [identity, leaves, refresh]);

  // Whose address the account has published, if any.
  const newest = account?.recent_txs[0]?.id;
  useEffect(() => {
    if (!identity || !hint?.account || state !== "live") return;
    let alive = true;
    client.ghostAddress(hint.account).then(
      (found) => alive && setReceiving(String(found?.address ?? "").toLowerCase() === identity.address ? "on" : "other"),
      (e) => alive && setReceiving(e instanceof ApiError && e.status === 404 ? "off" : "unknown"),
    );
    return () => {
      alive = false;
    };
  }, [client, identity, hint?.account, state, newest]);

  const mine = account?.keys.find((k) => k.key_id === wallet?.keyId);
  const canSpend = mine?.role.type === "owner";

  const value = useMemo<Ghost>(() => {
    const after = async <T,>(run: Promise<T>): Promise<T> => {
      try {
        return await run;
      } finally {
        // Whatever happened, read both balances again: a payment that errored may still have gone through.
        refresh();
        refreshAccount();
      }
    };
    const spend = async <T,>(request: Parameters<GhostWorker["call"]>[0], onProgress?: Progress): Promise<T> => {
      if (!canSpend) throw new Error("Only an owner key of this account can use private FANG: an agent's budget can't.");
      const fresh = await freshSecret(onProgress);
      return after(worker.call<T>(request, { fresh, onProgress }));
    };
    return {
      state,
      info: live ? info : null,
      locked: state === "live" && !!acting && !identity,
      opening,
      identity,
      balance,
      canSpend,
      receiving,
      warned,
      dismissWarning,
      error,
      unlock: async () => open(await freshSecret()),
      refresh,
      lookup: (who) => worker.call<PrivateRecipient | null>({ op: "lookup", who }),
      plan: (kind, to, amount) => worker.call<PrivatePlan>({ op: "plan", kind, to, amount }),
      publish: async (onProgress) => {
        const done = await spend<PrivateSent>({ op: "publish" }, onProgress);
        // It's in a block: this passkey's address is the account's published one from here on.
        setReceiving("on");
        return done;
      },
      shield: (amount, onProgress) => spend<PrivateSent>({ op: "shield", amount }, onProgress),
      send: (to, amount, opts, onProgress) => spend<PrivateSent[]>({ op: "send", to, amount, ...opts }, onProgress),
      unshield: (to, amount, onProgress) => spend<PrivateSent[]>({ op: "unshield", to, amount }, onProgress),
    };
  }, [state, live, info, acting, identity, opening, balance, canSpend, receiving, warned, dismissWarning, error, open, freshSecret, refresh, refreshAccount, worker]);

  return <GhostCtx.Provider value={value}>{children}</GhostCtx.Provider>;
}

export function useGhost(): Ghost {
  const g = useContext(GhostCtx);
  if (!g) throw new Error("useGhost outside GhostProvider");
  return g;
}
