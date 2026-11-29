"use client";

import "@/app/ghost.css";
import Link from "next/link";
import { displayFang } from "@/lib/format";
import { useGhost } from "@/lib/ghost/context";

/**
 * Home's two balance lines, Public and Private, only where the chain has private transfers on.
 * Off (or not known yet), this renders nothing: no private balance is ever made up.
 */
export function PrivateBalances({ publicDrops }: { publicDrops: string }) {
  const ghost = useGhost();
  if (ghost.state !== "live") return null;
  return (
    <dl className="ghost-lines" data-testid="balances">
      <dt>Public</dt>
      <dd><b data-testid="balance-public">{displayFang(publicDrops)}</b></dd>
      <dt>Private</dt>
      <dd>
        {ghost.balance ? (
          <b data-testid="balance-private">{displayFang(ghost.balance.balance)}</b>
        ) : ghost.locked ? (
          <button type="button" className="link" disabled={ghost.opening} onClick={() => ghost.unlock().catch(() => undefined)} data-testid="ghost-unlock">
            {ghost.opening ? "opening…" : "locked · unlock"}
          </button>
        ) : (
          <span className="dim">reading…</span>
        )}
      </dd>
    </dl>
  );
}

/** "Make private" and "Make public", under Send and Receive. Not offered to an agent's budget (a session key). */
export function PrivateActions() {
  const ghost = useGhost();
  if (ghost.state !== "live" || !ghost.canSpend) return null;
  return (
    <div className="actions ghost-actions" data-testid="ghost-actions">
      <Link className="btn" href="/private?do=in">Make private</Link>
      <Link className="btn" href="/private?do=out">Make public</Link>
    </div>
  );
}
