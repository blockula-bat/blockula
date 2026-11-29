"use client";

import "@/app/ghost.css";
import { useState } from "react";
import { Copy, ErrorNote, Spinner } from "@/components/ui";
import { friendly } from "@/lib/errors";
import { useGhost } from "@/lib/ghost/context";
import { Fingerprint, GhostOff, GhostWarning, UnlockPrivate } from "./parts";

/**
 * Receive's private side: "Turn on private receiving" publishes this wallet's private address
 * under the account (tag 53, `set_ghost_address`) after a short confirm, and from then on shows
 * the fingerprint to read out to whoever pays. The address itself (1,216 bytes) is never shown:
 * people pay the .boo name and compare the fingerprint.
 */
export function PrivateReceive({ name }: { name?: string }) {
  const ghost = useGhost();
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (ghost.state === "checking") return null;
  if (ghost.state === "off") return <GhostOff card={false} />;

  const publish = async () => {
    setError(null);
    setProgress("Starting…");
    try {
      await ghost.publish(setProgress);
      setConfirming(false);
    } catch (e) {
      setError(friendly(e));
    } finally {
      setProgress(null);
    }
  };
  const who = name ?? "your address";

  return (
    <section className="card stack" data-testid="private-receive">
      <span className="eyebrow">Receive privately</span>
      <GhostWarning />
      {!ghost.identity ? (
        <>
          <p className="m0">Your passkey opens your private FANG.</p>
          <UnlockPrivate />
          <ErrorNote error={ghost.error} />
        </>
      ) : ghost.receiving === "on" ? (
        <>
          <p className="m0" data-testid="private-receiving-on">
            Private receiving is on. People can pay <b>{who}</b> privately.
          </p>
          <div className="ghost-fp-box">
            <p className="dim small">Your fingerprint. Read it out to whoever pays you, so they know the address is yours.</p>
            <Fingerprint value={ghost.identity.fingerprint} />
          </div>
          <Copy text={ghost.identity.fingerprint} label="Copy fingerprint" />
        </>
      ) : !ghost.canSpend ? (
        <p className="m0" data-testid="ghost-agent">This key is an agent&apos;s budget: it can&apos;t turn on private receiving.</p>
      ) : confirming ? (
        <div className="stack" data-testid="publish-confirm">
          <p className="m0">
            This publishes your private address under <b>{who}</b>, so anyone can pay you privately. It&apos;s public that you turned it on; what you receive isn&apos;t. A small network fee applies.
          </p>
          {ghost.receiving === "other" && <p className="warn m0">It replaces the address another passkey published for this account: private payments will come to this passkey from now on.</p>}
          <div className="row-gap">
            <button className="btn" disabled={!!progress} onClick={() => setConfirming(false)}>Cancel</button>
            <button className="btn primary" disabled={!!progress} onClick={publish} data-testid="publish-go">
              {progress ? <Spinner>{progress}</Spinner> : "Turn it on"}
            </button>
          </div>
          <ErrorNote error={error} />
        </div>
      ) : (
        <>
          {ghost.receiving === "other" ? (
            <p className="m0" data-testid="private-receiving-other">Private receiving is on for another passkey of this account, so private payments go to that one.</p>
          ) : (
            <p className="m0">Let people pay {who} without anyone seeing how much.</p>
          )}
          <button className="btn" disabled={ghost.receiving === "unknown" || !!ghost.info?.paused} onClick={() => setConfirming(true)} data-testid="publish-start">
            {ghost.receiving === "other" ? "Receive on this passkey instead" : "Turn on private receiving"}
          </button>
          {ghost.info?.paused && <p className="warn small m0">Private transfers are paused on this network.</p>}
        </>
      )}
    </section>
  );
}
