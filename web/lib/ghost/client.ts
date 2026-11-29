"use client";

/**
 * 👻 The page's side of the ghost worker (lib/ghost/worker.ts): one worker per tab, started the
 * first time private FANG is used, and calls that resolve with the worker's answer. Proofs are
 * made there, so the page stays responsive while one runs.
 */
import type { GhostCall, GhostReply, GhostRequest, GhostSecret } from "./protocol";

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (text: string) => void;
}

const bytesOf = (s: GhostSecret) => (s.kind === "passkey" ? s.prf : s.seed);

export class GhostWorker {
  private worker: Worker | null = null;
  private next = 1;
  private readonly waiting = new Map<number, Waiting>();

  private start(): Worker {
    if (this.worker) return this.worker;
    // The bundler emits the worker (and, through @blockula/sdk/ghost, the prover's committed .wasm) as files of this origin.
    const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<GhostReply>) => {
      const m = e.data;
      const call = this.waiting.get(m.id);
      if (!call) return;
      if ("progress" in m) return call.onProgress?.(m.progress);
      this.waiting.delete(m.id);
      if (m.ok) return call.resolve(m.value);
      const err = new Error(m.error.message);
      err.name = m.error.name;
      call.reject(err);
    };
    w.onerror = (e) => {
      // The worker didn't load or died: every call waiting on it fails, and the next one starts another.
      const err = new Error(`The private-transfer worker stopped${e.message ? ` (${e.message})` : ""}. If you were sending, check your activity before trying again.`);
      for (const call of this.waiting.values()) call.reject(err);
      this.waiting.clear();
      this.stop();
    };
    this.worker = w;
    return w;
  }

  /**
   * Runs `request` in the worker. `fresh` is the secret of a passkey check made just now, for the
   * ops that sign or prove. Every secret's buffer is transferred: this side's copy is detached.
   */
  call<T>(request: GhostRequest, opts: { fresh?: GhostSecret; onProgress?: (text: string) => void } = {}): Promise<T> {
    const id = this.next++;
    const message: GhostCall = { ...request, id, ...(opts.fresh ? { fresh: opts.fresh } : {}) };
    const secrets = [...(request.op === "open" ? [request.secret] : []), ...(opts.fresh ? [opts.fresh] : [])];
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress: opts.onProgress });
      try {
        this.start().postMessage(message, secrets.map((s) => bytesOf(s).buffer as ArrayBuffer));
      } catch (e) {
        this.waiting.delete(id);
        for (const s of secrets) bytesOf(s).fill(0);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** Ends the worker, and with it the keys it holds. */
  stop() {
    this.worker?.terminate();
    this.worker = null;
  }
}
