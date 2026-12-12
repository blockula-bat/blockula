"use client";

// The donation service's HTTP API (services/donations/README.md), from the browser. Its origin is
// the build's NEXT_PUBLIC_DONATIONS_API, the only origin besides the nodes that the CSP lets the
// page reach. Every answer is a stranger's JSON: lib/donations.ts reads it field by field.
import { useCallback, useEffect, useState } from "react";
import { DONATIONS_API } from "./config";
import { readStatus, refusalText, type DonationStatus } from "./donations.ts";

/** A request the service refused, with its code word (`already_linked`, `nonce_expired`, …). */
export class DonationsError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "DonationsError";
  }
}

/** GET `path`, or POST `body` to it as JSON. Throws `DonationsError` with words for the person. */
export async function donations(path: string, body?: unknown): Promise<unknown> {
  if (!DONATIONS_API) throw new DonationsError(0, "not_set_up", "Donations aren't set up here.");
  let res: Response;
  try {
    res = await fetch(`${DONATIONS_API}${path}`, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new DonationsError(0, "unreachable", "The donation service isn't answering. Try again in a minute.");
  }
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code = json !== null && typeof json === "object" && typeof (json as { error?: unknown }).error === "string" ? (json as { error: string }).error : "error";
    throw new DonationsError(res.status, code.slice(0, 40), refusalText(json, res.status));
  }
  return json;
}

/** The service's `/status`, read once and again on `reload`. */
export function useDonationStatus(): { status: DonationStatus | null; error: string | null; reload: () => void } {
  const [state, setState] = useState<{ status: DonationStatus | null; error: string | null }>({ status: null, error: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!DONATIONS_API) return;
    let stop = false;
    donations("/status").then(
      (raw) => !stop && setState({ status: readStatus(raw), error: null }),
      (e: Error) => !stop && setState((s) => ({ status: s.status, error: e.message })),
    );
    return () => void (stop = true);
  }, [n]);
  return { ...state, reload: useCallback(() => setN((x) => x + 1), []) };
}
