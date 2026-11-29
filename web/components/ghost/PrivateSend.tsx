"use client";

import "@/app/ghost.css";
import "@/app/money.css";
import { parseFang } from "@blockula/sdk";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { ReviewRows } from "@/components/explorer/Review";
import { ErrorNote, Spinner } from "@/components/ui";
import { Unit } from "@/components/Unit";
import { friendly } from "@/lib/errors";
import { displayFang, fangInput } from "@/lib/format";
import { useGhost } from "@/lib/ghost/context";
import type { PrivatePlan, PrivateRecipient, PrivateSent } from "@/lib/ghost/protocol";
import { sameFingerprint } from "@/lib/ghost/status";
import { Fingerprint, GhostWarning, PrivateDone, UnlockPrivate } from "./parts";

const exact = (d: bigint | string) => displayFang(d, { exact: true });
const utf8Len = (s: string) => new TextEncoder().encode(s).length;

type Found =
  | { state: "empty" }
  | { state: "checking" }
  | { state: "ok"; recipient: PrivateRecipient }
  /** An account that hasn't published a private address. */
  | { state: "none"; who: string }
  | { state: "bad"; msg: string };

/** The private address `input` has published, as this wallet's node reports it. */
function usePrivateRecipient(input: string, ready: boolean): Found {
  const { lookup } = useGhost();
  const [found, setFound] = useState<Found>({ state: "empty" });
  useEffect(() => {
    const q = input.trim().toLowerCase();
    if (!q || !ready) return setFound({ state: "empty" });
    setFound({ state: "checking" });
    let live = true;
    const t = setTimeout(async () => {
      try {
        const r = await lookup(q);
        if (live) setFound(r ? { state: "ok", recipient: r } : { state: "none", who: q });
      } catch (e) {
        if (live) setFound({ state: "bad", msg: friendly(e) });
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // `lookup` is a new function whenever the ghost state changes; the input and readiness are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, ready]);
  return found;
}

/**
 * Send's private side (tag 51): to a .boo name (or address) that published a private address.
 * That address is one node's word and a private send can't be undone, so nothing is proven or
 * sent until the payer confirmed its fingerprint with the recipient: typed as they read it out, or
 * ticked as compared. Either way the SDK is given a fingerprint and refuses any other address.
 */
export function PrivateSend({ to, setTo, amount, setAmount, toggle }: { to: string; setTo: (v: string) => void; amount: string; setAmount: (v: string) => void; toggle: ReactNode }) {
  const ghost = useGhost();
  const [memo, setMemo] = useState("");
  const [plan, setPlan] = useState<PrivatePlan | null>(null);
  const [typed, setTyped] = useState("");
  const [compared, setCompared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<PrivateSent[] | null>(null);
  const open = !!ghost.identity;
  const found = usePrivateRecipient(to, open);

  const have = ghost.balance ? BigInt(ghost.balance.balance) : null;
  const fee = ghost.info?.fee ?? 0n;
  const most = have !== null ? (have > fee ? have - fee : 0n) : null;
  let drops: bigint | null = null;
  let amountErr: string | null = null;
  try {
    if (amount.trim()) {
      drops = parseFang(amount);
      if (drops === 0n) amountErr = "Enter more than zero.";
      else if (most !== null && drops > most) amountErr = have === 0n ? "You have no private FANG yet. Make some private first." : `You can send up to ${exact(most)} privately (${exact(have ?? 0n)} private, less the ${exact(fee)} fee).`;
    }
  } catch {
    amountErr = "Use a number like 1 or 0.25 (up to 9 decimals).";
  }
  const memoErr = utf8Len(memo) > 256 ? "Memos are limited to 256 bytes." : null;
  const self = found.state === "ok" && found.recipient.address === ghost.identity?.address;
  const canReview = found.state === "ok" && !self && drops !== null && !amountErr && !memoErr;

  const toReview = async () => {
    if (found.state !== "ok" || drops === null) return;
    setBusy(true);
    setError(null);
    try {
      setPlan(await ghost.plan("send", found.recipient.recipient, drops.toString()));
      setTyped("");
      setCompared(false);
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  };

  if (sent) return <main className="narrow stack-lg"><PrivateDone title="Sent privately" sent={sent} /></main>;

  if (plan && found.state === "ok" && drops !== null) {
    const { recipient } = found;
    const typedOk = sameFingerprint(typed, recipient.fingerprint);
    const confirmed = typedOk || compared;
    const confirm = async () => {
      if (!confirmed) return;
      setError(null);
      setProgress("Starting…");
      try {
        // The fingerprint the payer confirmed: what they typed, or the one shown that they ticked
        // as compared. The SDK pays only an address with exactly this fingerprint.
        setSent(await ghost.send(recipient.recipient, drops.toString(), { memo, fingerprint: typedOk ? typed.trim() : recipient.fingerprint }, setProgress));
      } catch (e) {
        setError(friendly(e));
      } finally {
        setProgress(null);
      }
    };
    return (
      <main className="narrow stack">
        <div className="section-head">
          <span className="eyebrow">Read it twice</span>
          <h1>Review</h1>
        </div>
        <section className="card stack review" data-testid="private-review">
          <p className="summary review-action">You send {exact(drops)} privately to {recipient.recipient}</p>
          <div className="ghost-fp-box" data-testid="private-fingerprint">
            <p>Private send to <b>{recipient.recipient}</b> · fingerprint</p>
            <Fingerprint value={recipient.fingerprint} />
            <p className="dim small">Ask {recipient.recipient} to read out the fingerprint their wallet shows under Receive. It must match exactly.</p>
          </div>
          <label className="field">
            <span>Type the fingerprint they read out</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="xxxx-xxxx-xxxx-xxxx-xxxx" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="mono" data-testid="fingerprint-input" />
          </label>
          <div className="name-status" aria-live="polite">
            {typed.trim() ? typedOk ? <span className="ok" data-testid="fingerprint-ok">✓ It matches.</span> : <span className="warn" data-testid="fingerprint-bad">That isn&apos;t this fingerprint. Don&apos;t send until it matches.</span> : null}
          </div>
          <label className="money-check">
            <input type="checkbox" checked={compared} onChange={(e) => setCompared(e.target.checked)} data-testid="fingerprint-compared" />
            <span>Or: I compared it with {recipient.recipient} myself, and it matches.</span>
          </label>
          <ReviewRows
            rows={[
              { k: "Amount", v: exact(drops), hint: "hidden from everyone else" },
              { k: "Fee", v: exact(plan.totalFees), hint: plan.merges ? `${plan.merges + 1} steps: your notes are merged first` : "paid from your private FANG; public, and burned" },
              { k: "Total", v: <b>{exact(drops + BigInt(plan.totalFees))}</b>, total: true },
              !!memo && { k: "Memo", v: <><i>“{memo}”</i> <span className="dim small">(only they can read it)</span></> },
            ]}
          />
          <p className="money-final" data-testid="private-final">A private send can&apos;t be undone, and nobody can look up where it went.</p>
          <div className="row-gap review-actions">
            <button className="btn" disabled={!!progress} onClick={() => setPlan(null)}>← Edit</button>
            <button className="btn grow primary" disabled={!confirmed || !!progress} onClick={confirm} data-testid="private-confirm">
              {progress ? <Spinner>{progress}</Spinner> : "Confirm & send privately"}
            </button>
          </div>
          <details className="how">
            <summary>Why the fingerprint</summary>
            <p className="dim small">Your node looked up {recipient.recipient}&apos;s private address, and nothing proves it&apos;s theirs. The fingerprint is a short code of that address: if it&apos;s the one they read to you, the address is theirs.</p>
          </details>
          <ErrorNote error={error} />
        </section>
      </main>
    );
  }

  return (
    <main className="narrow stack-lg">
      <Link href="/" className="back">← Home</Link>
      <h1>Send FANG</h1>
      <GhostWarning />
      <section className="card stack">
        {toggle}
        {!open ? (
          <>
            <p className="m0">Your passkey opens your private FANG.</p>
            <UnlockPrivate />
            <ErrorNote error={ghost.error} />
          </>
        ) : !ghost.canSpend ? (
          <p className="m0" data-testid="ghost-agent">This key is an agent&apos;s budget: it can send public FANG only.</p>
        ) : ghost.info?.paused ? (
          <p className="warn m0">Private transfers are paused on this network by its validators.</p>
        ) : (
          <>
            <label className="field">
              <span>To</span>
              <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="alice.boo" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            </label>
            <div className="name-status" aria-live="polite" data-testid="private-recipient">
              {found.state === "checking" && <Spinner>Looking up…</Spinner>}
              {found.state === "ok" && !self && <span className="ok">Private send to {found.recipient.recipient} · fingerprint <span className="mono">{found.recipient.fingerprint}</span></span>}
              {self && <span className="warn">That&apos;s your own private address.</span>}
              {found.state === "none" && <span className="warn">{found.who} can&apos;t receive privately yet. They turn on private receiving in their wallet first (Receive).</span>}
              {found.state === "bad" && <span className="warn">{found.msg}</span>}
            </div>
            <label className="field">
              <span>Amount</span>
              <div className="suffix-input">
                <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" inputMode="decimal" />
                <span className="suffix"><Unit /></span>
              </div>
            </label>
            <div className="name-status money-amount-row">
              {amountErr ? <span className="warn">{amountErr}</span> : <span className="dim small" data-testid="can-send-private">Private now: {have !== null ? exact(have) : "…"}</span>}
              <button type="button" className="btn small ghost" disabled={!most} onClick={() => most && setAmount(fangInput(most))}>Max</button>
            </div>
            <label className="field">
              <span>Memo <span className="dim">(optional, private: only they can read it)</span></span>
              <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="trick or treat" />
            </label>
            {memoErr && <span className="warn">{memoErr}</span>}
            <button className="btn primary" disabled={!canReview || busy} onClick={toReview}>
              {busy ? <Spinner>Preparing…</Spinner> : "Review"}
            </button>
            {have === 0n && <p className="dim small m0">Nothing private yet. <Link href="/private">Make some FANG private</Link> first.</p>}
            <ErrorNote error={error} />
          </>
        )}
      </section>
    </main>
  );
}
