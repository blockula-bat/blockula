"use client";

import "@/app/ghost.css";
import "@/app/money.css";
import Link from "next/link";
import { Amount, Loading, plural, Section, Stat } from "@/components/explorer/kit";
import { MAINNET_CHAIN_ID, RPC } from "@/lib/config";
import { type NodeError, useNode } from "@/lib/explorer/node";
import { to } from "@/lib/explorer/routes";
import type { ChainStatus } from "@/lib/explorer/types";
import { GHOST_OFF, GHOST_WARNING, ghostInfo, ghostLive, poolFill } from "@/lib/ghost/status";

/**
 * 👻 The private pool (Ghost Mode), from the node's `/api/ghost`: on or off, paused, how much is
 * in it against its cap, how many notes and spends, and the fees. Everything here is public by
 * design; nothing about any one private transfer is.
 */
export default function GhostPoolPage() {
  const pool = useNode<unknown>("/ghost", { every: 5000 });
  const status = useNode<ChainStatus>("/status", { every: 5000 });
  const info = ghostInfo(pool.data);
  // A node without the endpoint (404) is a chain without Ghost Mode: the same state as "off".
  const missing = !!pool.error && !pool.data && (pool.error as NodeError).status >= 400 && (pool.error as NodeError).status < 500;
  const answered = pool.data !== undefined || missing;
  const live = ghostLive(info, status.data?.chain_id, MAINNET_CHAIN_ID);

  return (
    <main className="wide stack-lg">
      <nav className="crumbs" aria-label="Breadcrumbs">
        <Link href={to.explore()}>Explore</Link>
        <span>/</span>
        <span>Private pool</span>
      </nav>
      <div className="page-head">
        <span className="eyebrow">Ghost Mode</span>
        <h1>The private pool</h1>
        <span className="sub">Where private FANG lives. Its totals are public; who holds what isn&apos;t.</span>
      </div>

      {!answered || !status.data ? (
        pool.error && !missing ? <p className="error" role="alert">Can&apos;t read the pool from this node right now.</p> : <Loading>Asking the network…</Loading>
      ) : !live || !info ? (
        <section className="card stack" data-testid="ghost-pool-off">
          <span className="ghost-state off">off</span>
          <p className="summary m0" data-testid="ghost-off">{GHOST_OFF}</p>
          <p className="dim m0">It&apos;s built into every node and switched off until a chain&apos;s governance turns it on. Nothing is in the pool, and no private transaction can run.</p>
        </section>
      ) : (
        <>
          <section className="card plate stack" data-testid="ghost-pool">
            <div className="row-gap">
              <span className={`ghost-state ${info.paused ? "paused" : "on"}`} data-testid="ghost-pool-state">{info.paused ? "paused" : "on"}</span>
              <span className="dim small">{GHOST_WARNING}</span>
            </div>
            {info.paused && (
              <p className="warn m0">
                Paused by the validators{info.pausedFrom != null ? ` from block #${info.pausedFrom.toLocaleString("en-US")}` : ""}: nothing moves in or out until governance resumes it. The FANG in it stays where it is.
              </p>
            )}
            {!info.paused && info.pauseVotes > 0 && (
              <p className="warn m0">
                {plural(info.pauseVotes, "validator")} of the {info.pauseThreshold} it takes voted to pause it this epoch.
              </p>
            )}
            <div className="figures">
              <Stat v={<Amount drops={info.pool} />} k="in the pool" />
              <Stat v={<Amount drops={info.poolCap} />} k="the most it may hold" />
              <Stat v={info.frontierSize.toLocaleString("en-US")} k="notes made" />
              <Stat v={info.nullifiers.toLocaleString("en-US")} k="notes spent" />
            </div>
            <progress className="ghost-cap" max={100} value={poolFill(info)} aria-label="How full the pool is" />
          </section>

          <div className="cols">
            <Section title="Fees">
              <dl className="details" data-testid="ghost-fees">
                <dt>A private send</dt>
                <dd><Amount drops={info.fee} exact /> <span className="dim small">paid from private FANG, burned</span></dd>
                <dt>Making FANG public</dt>
                <dd>
                  <Amount drops={info.fee} exact /> <span className="dim small">or <Amount drops={info.feeNewAccount} exact /> when it opens the recipient&apos;s account</span>
                </dd>
                <dt>Making FANG private</dt>
                <dd>the usual network fee + <Amount drops={info.verifyFee} exact /> <span className="dim small">for checking the proof</span></dd>
              </dl>
              <p className="card-note">Every private transaction pays the same fee, so a fee says nothing about who sent it.</p>
            </Section>
            <Section title="What everyone can see">
              <ul className="money-terms">
                <li>That a private transaction happened, when, and its fee.</li>
                <li>FANG going in (from which account, how much) and coming out (to which account, how much).</li>
                <li>These totals.</li>
              </ul>
              <p className="card-note">Not who holds private FANG, who paid whom, or how much.</p>
              <details className="raw mt-16">
                <summary>Technical details</summary>
                <dl className="details">
                  <dt>Circuit</dt>
                  <dd>#{info.circuitId}</dd>
                  <dt>Anchor window</dt>
                  <dd>{plural(info.anchorWindow, "block")}</dd>
                  <dt>Fee grid</dt>
                  <dd><Amount drops={info.feeGrid} exact /></dd>
                  <dt>Chain instance</dt>
                  <dd className="mono small">{info.instance}</dd>
                </dl>
              </details>
              <p className="card-note">
                <a href={`${RPC}/api/ghost`} target="_blank" rel="noreferrer">The node&apos;s own answer ↗</a>
              </p>
            </Section>
          </div>
        </>
      )}
    </main>
  );
}
