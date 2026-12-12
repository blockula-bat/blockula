/**
 * NEXT_PUBLIC_DONATIONS_API: the donation service's origin (services/donations,
 * docs/DONATIONS.md). No imports, so next.config.ts and lib/donations.test.mjs load it as it is.
 */

/**
 * The service's origin from the variable's value: `https://host[:port]` and nothing else. Unset
 * gives `undefined` (the pages then say donations aren't set up). Anything else throws, which
 * fails the build: the origin goes into the CSP's `connect-src`.
 */
export function donationsApi(v: string | undefined): string | undefined {
  const s = v?.trim().replace(/\/+$/, "");
  if (!s) return undefined;
  const bad = (why: string) => new Error(`NEXT_PUBLIC_DONATIONS_API is ${JSON.stringify(s)}; ${why}.`);
  if (!/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(s)) throw bad("it must be an https origin, like https://donations.blockula.app (no path, no http)");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw bad("it isn't a web address");
  }
  if (u.username || u.password || !u.hostname.includes(".") || u.hostname.startsWith(".") || u.hostname.endsWith(".")) throw bad("it must be an https origin with a full host name");
  return u.origin;
}
