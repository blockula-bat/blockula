"use client";

import "@/app/ghost.css";
import Link from "next/link";
import type { ReactNode } from "react";
import { ExplorerLink } from "@/components/ui";
import { explorer } from "@/lib/config";
import { displayFang } from "@/lib/format";
import { useGhost } from "@/lib/ghost/context";
import type { PrivateSent } from "@/lib/ghost/protocol";
import { GHOST_OFF, GHOST_WARNING } from "@/lib/ghost/status";

/** Where Ghost Mode isn't on: one sentence, and nothing to press. */
export function GhostOff({ card = true }: { card?: boolean }) {
  const line = (
    <p className={card ? "summary m0" : "dim small m0"} data-testid="ghost-off">
      {GHOST_OFF}
    </p>
  );
  if (!card) return line;
  return (
    <section className="card stack">
      {line}
      <p className="dim m0">Your public FANG works as usual.</p>
    </section>
  );
}

/** Once, the first time private FANG comes up on a test chain. */
export function GhostWarning() {
  const { warned, dismissWarning } = useGhost();
  if (warned) return null;
  return (
    <div className="banner" role="note" data-testid="ghost-warning">
      <b>{GHOST_WARNING}</b>{" "}
      <button type="button" className="link" onClick={dismissWarning}>
        Got it
      </button>
    </div>
  );
}

/** The private side is live but not open in this tab: one button, which asks the passkey. */
export function UnlockPrivate({ children = "Unlock private FANG" }: { children?: ReactNode }) {
  const { unlock, opening } = useGhost();
  return (
    <button type="button" className="btn" disabled={opening} onClick={() => unlock().catch(() => undefined)} data-testid="ghost-unlock">
      {opening ? "Opening…" : children}
    </button>
  );
}

/** A fingerprint, set to be read aloud. */
export function Fingerprint({ value }: { value: string }) {
  return (
    <span className="ghost-fp" data-testid="ghost-fingerprint">
      {value}
    </span>
  );
}

const exact = (drops: string | bigint) => displayFang(drops, { exact: true });

/** After a private transaction: what happened, the receipt, and the proof's cost folded away. */
export function PrivateDone({ title, sent, children }: { title: string; sent: PrivateSent[]; children?: ReactNode }) {
  const last = sent[sent.length - 1];
  const fees = sent.reduce((sum, s) => sum + BigInt(s.fee), 0n);
  return (
    <section className="card stack center" data-testid="ghost-done">
      <h1>{title}</h1>
      <p className="summary">{last.summary}</p>
      {last.height != null && <p className="dim m0">Sealed in block #{last.height}. That&apos;s final.</p>}
      {children}
      <div className="row-gap center-row">
        {last.id && (
          <ExplorerLink className="btn" href={explorer.tx(last.id)}>
            View the receipt
          </ExplorerLink>
        )}
        <Link className="btn primary" href="/">
          Done
        </Link>
      </div>
      <details className="how">
        <summary>Details</summary>
        <p className="dim small">
          {sent.length > 1 ? `${sent.length} transactions (your notes were merged first). ` : ""}Fees: {exact(fees)}.
          {sent.some((s) => s.proveMs > 0) ? ` Proved on this device in ${sent.map((s) => `${s.proveMs} ms`).join(", ")}.` : ""}
        </p>
      </details>
    </section>
  );
}
