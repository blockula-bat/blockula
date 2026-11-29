"use client";

import "@/app/ghost.css";
import "@/app/money.css";
import { isAddress, parseFang } from "@blockula/sdk";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ReviewRows } from "@/components/explorer/Review";
import { RequireWallet } from "@/components/Gate";
import { GhostOff, GhostWarning, PrivateDone, UnlockPrivate } from "@/components/ghost/parts";
import { ErrorNote, Spinner } from "@/components/ui";
import { Unit } from "@/components/Unit";
import { friendly } from "@/lib/errors";
import { displayFang, fangInput, shortAddr } from "@/lib/format";
import { useGhost } from "@/lib/ghost/context";
import type { PrivatePlan, PrivateSent } from "@/lib/ghost/protocol";
import { GHOST_KEY_NOTE, memoLine } from "@/lib/ghost/status";
import { useUnlocked } from "@/lib/wallet";

export default function PrivatePage() {
  return (
    <RequireWallet>
      <Suspense>
        <Private />
      </Suspense>
    </RequireWallet>
  );
}

const exact = (d: bigint | string) => displayFang(d, { exact: true });

/** An amount field's drops, or why not. */
function amountOf(text: string, most: bigint | null, mostWords: string): { drops: bigint | null; error: string | null } {
  if (!text.trim()) return { drops: null, error: null };
  try {
    const drops = parseFang(text);
    if (drops === 0n) return { drops: null, error: "Enter more than zero." };
    if (most !== null && drops > most) return { drops: null, error: mostWords };
    return { drops, error: null };
  } catch {
    return { drops: null, error: "Use a number like 1 or 0.25 (up to 9 decimals)." };
  }
}

function Private() {
  const ghost = useGhost();
  const { account } = useUnlocked();
  const params = useSearchParams();
  const [tab, setTab] = useState<"in" | "out">(params.get("do") === "out" ? "out" : "in");
  const [done, setDone] = useState<{ title: string; sent: PrivateSent[] } | null>(null);

  if (done)
    return (
      <main className="narrow stack-lg">
        <PrivateDone title={done.title} sent={done.sent} />
      </main>
    );

  return (
    <main className="narrow stack-lg">
      <Link href="/" className="back">← Home</Link>
      <h1>Private FANG</h1>
      {ghost.state === "checking" && <Spinner>Asking the network…</Spinner>}
      {ghost.state === "off" && <GhostOff />}
      {ghost.state === "live" && (
        <>
          <GhostWarning />
          <p className="summary m0">Private FANG hides amounts and who you pay.</p>
          <section className="card">
            <dl className="ghost-lines" data-testid="balances">
              <dt>Public</dt>
              <dd><b data-testid="balance-public">{account ? exact(account.balance) : "…"}</b></dd>
              <dt>Private</dt>
              <dd>{ghost.balance ? <b data-testid="balance-private">{exact(ghost.balance.balance)}</b> : ghost.locked ? <span className="dim">locked</span> : <span className="dim">reading…</span>}</dd>
            </dl>
          </section>
          {ghost.info?.paused && <p className="warn m0" data-testid="ghost-paused">Private transfers are paused on this network by its validators. Your private FANG is still yours; it can move again once governance resumes the pool.</p>}
          {ghost.locked ? (
            <section className="card stack">
              <p className="m0">Your passkey opens your private FANG.</p>
              <UnlockPrivate />
              <ErrorNote error={ghost.error} />
            </section>
          ) : !ghost.canSpend ? (
            <section className="card" data-testid="ghost-agent">
              <p className="m0">This key is an agent&apos;s budget. It can send public FANG only: it can&apos;t make FANG private or spend private FANG.</p>
            </section>
          ) : (
            !ghost.info?.paused && (
              <section className="card stack">
                <div className="ghost-tabs" role="tablist">
                  <button type="button" role="tab" aria-selected={tab === "in"} onClick={() => setTab("in")}>Make private</button>
                  <button type="button" role="tab" aria-selected={tab === "out"} onClick={() => setTab("out")}>Make public</button>
                </div>
                {tab === "in" ? <MakePrivate onDone={(s) => setDone({ title: "Made private", sent: [s] })} /> : <MakePublic onDone={(sent) => setDone({ title: "Made public", sent })} />}
              </section>
            )
          )}
          {ghost.balance && ghost.balance.notes.length > 0 && (
            <details className="how" data-testid="ghost-notes">
              <summary>Your private notes ({ghost.balance.notes.length})</summary>
              <ul className="ghost-notes">
                {ghost.balance.notes.map((n, i) => (
                  <li key={i}>
                    <b>{exact(n.value)}</b>
                    <span className="dim small">block #{n.height}</span>
                    {/* A memo is its sender's text: shown as data, cut to a line. */}
                    {n.memo && <span className="ghost-memo">“{memoLine(n.memo)}”</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <details className="how">
            <summary>How it works</summary>
            <p className="dim small">
              Making FANG private moves it into a shared pool as a note only your passkey can open. A private send proves, on this device, that you own enough without saying who you are, who you pay or how much. Making it public again shows the amount and where it goes. Everyone can see that a private transaction happened and its fee, and the <Link href="/ghost">pool&apos;s totals</Link>.
            </p>
            <p className="dim small">{GHOST_KEY_NOTE} Your notes are found by reading the chain, so they come back on any browser this passkey opens.</p>
          </details>
        </>
      )}
    </main>
  );
}

/** Shield (tag 50): public FANG of this account into a private note of its own. */
function MakePrivate({ onDone }: { onDone: (sent: PrivateSent) => void }) {
  const ghost = useGhost();
  const { account } = useUnlocked();
  const [amount, setAmount] = useState("");
  const [review, setReview] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const can = account ? BigInt((account as { transferable?: string }).transferable ?? account.balance) : null;
  const { drops, error: amountErr } = amountOf(amount, can, can !== null ? `You can make up to ${exact(can)} private, less the fee.` : "");
  const verifyFee = ghost.info?.verifyFee ?? 0n;

  const confirm = async () => {
    if (drops === null) return;
    setError(null);
    setProgress("Starting…");
    try {
      onDone(await ghost.shield(drops.toString(), setProgress));
    } catch (e) {
      setError(friendly(e));
    } finally {
      setProgress(null);
    }
  };

  if (review && drops !== null)
    return (
      <div className="stack" data-testid="shield-review">
        <p className="summary m0">Make {exact(drops)} private</p>
        <ReviewRows
          rows={[
            { k: "Amount", v: exact(drops), hint: "public: everyone sees how much went in, and from which account" },
            { k: "Fee", v: `network fee + ${exact(verifyFee)}`, hint: "for checking the proof; burned" },
          ]}
        />
        <p className="dim small m0">{GHOST_KEY_NOTE}</p>
        <div className="row-gap">
          <button className="btn" disabled={!!progress} onClick={() => setReview(false)}>← Edit</button>
          <button className="btn primary" disabled={!!progress} onClick={confirm} data-testid="shield-confirm">
            {progress ? <Spinner>{progress}</Spinner> : "Confirm"}
          </button>
        </div>
        <ErrorNote error={error} />
      </div>
    );

  return (
    <div className="stack">
      <label className="field">
        <span>Amount</span>
        <div className="suffix-input">
          <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" inputMode="decimal" data-testid="shield-amount" />
          <span className="suffix"><Unit /></span>
        </div>
      </label>
      <div className="name-status">{amountErr ? <span className="warn">{amountErr}</span> : <span className="dim small">Public now: {can !== null ? exact(can) : "…"}</span>}</div>
      <button className="btn primary" disabled={drops === null} onClick={() => setReview(true)}>Make private</button>
    </div>
  );
}

/** Unshield (tag 52): private FANG out to a public account. The amount and the recipient become public. */
function MakePublic({ onDone }: { onDone: (sent: PrivateSent[]) => void }) {
  const ghost = useGhost();
  const { account, wallet } = useUnlocked();
  const mine = account?.names[0] ?? wallet.account;
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [plan, setPlan] = useState<PrivatePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const have = ghost.balance ? BigInt(ghost.balance.balance) : null;
  const fee = ghost.info?.fee ?? 0n;
  const most = have !== null ? (have > fee ? have - fee : 0n) : null;
  const { drops, error: amountErr } = amountOf(amount, most, most !== null ? `You can make up to ${exact(most)} public (${exact(have ?? 0n)} private, less the ${exact(fee)} fee).` : "");
  const target = to.trim().toLowerCase() || mine;
  const label = isAddress(target) ? shortAddr(target) : target;

  const toReview = async () => {
    if (drops === null) return;
    setBusy(true);
    setError(null);
    try {
      setPlan(await ghost.plan("unshield", target, drops.toString()));
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (drops === null) return;
    setError(null);
    setProgress("Starting…");
    try {
      onDone(await ghost.unshield(target, drops.toString(), setProgress));
    } catch (e) {
      setError(friendly(e));
      setPlan(null);
    } finally {
      setProgress(null);
    }
  };

  if (plan && drops !== null)
    return (
      <div className="stack" data-testid="unshield-review">
        <p className="summary m0">Make {exact(drops)} public, to {label}</p>
        <p className="warn m0" data-testid="unshield-public">The amount and who receives it will be public.</p>
        <ReviewRows
          rows={[
            { k: "To", v: <span className="money-payee">{target}</span> },
            { k: "Amount", v: exact(drops) },
            { k: "Fee", v: exact(plan.totalFees), hint: [plan.opensAccount ? "includes opening their account (burned)" : "", plan.merges ? `${plan.merges + 1} steps: your notes are merged first` : ""].filter(Boolean).join(" · ") || "paid from your private FANG; burned" },
            { k: "Total", v: <b>{exact(drops + BigInt(plan.totalFees))}</b>, total: true },
          ]}
        />
        <div className="row-gap">
          <button className="btn" disabled={!!progress} onClick={() => setPlan(null)}>← Edit</button>
          <button className="btn primary" disabled={!!progress} onClick={confirm} data-testid="unshield-confirm">
            {progress ? <Spinner>{progress}</Spinner> : "Confirm"}
          </button>
        </div>
        <ErrorNote error={error} />
      </div>
    );

  return (
    <div className="stack">
      <label className="field">
        <span>To <span className="dim">(blank: your own account)</span></span>
        <input value={to} onChange={(e) => setTo(e.target.value)} placeholder={mine} autoCapitalize="none" autoCorrect="off" spellCheck={false} data-testid="unshield-to" />
      </label>
      <label className="field">
        <span>Amount</span>
        <div className="suffix-input">
          <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" inputMode="decimal" data-testid="unshield-amount" />
          <span className="suffix"><Unit /></span>
        </div>
      </label>
      <div className="name-status money-amount-row">
        {amountErr ? <span className="warn">{amountErr}</span> : <span className="dim small">Private now: {have !== null ? exact(have) : "…"}</span>}
        <button type="button" className="btn small ghost" disabled={!most} onClick={() => most && setAmount(fangInput(most))}>Max</button>
      </div>
      <button className="btn primary" disabled={drops === null || busy} onClick={toReview}>
        {busy ? <Spinner>Preparing…</Spinner> : "Make public"}
      </button>
      <ErrorNote error={error} />
    </div>
  );
}
