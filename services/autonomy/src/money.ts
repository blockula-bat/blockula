/**
 * Money as whole numbers: USD and USDC are counted in millionths (micro, 6 decimals, as USDC is on
 * Base), in bigint. No amount here is ever a JS float.
 */
export const MICRO = 1_000_000n;

/** USD or USDC text ("14.40", "5", "0.000001") as micro units. Throws on anything else. */
export function parseUsd(text: unknown): bigint {
  if (typeof text !== "string" || !/^\d{1,15}(\.\d{1,6})?$/.test(text)) throw new Error(`${JSON.stringify(text)} isn't an amount, like "5" or "14.40": amounts are text, never numbers`);
  const [whole, frac = ""] = text.split(".");
  return BigInt(whole) * MICRO + BigInt(frac.padEnd(6, "0"));
}

/** Micro units as text with at least two decimals ("14.40"), more only when they aren't zero. */
export function formatUsd(micro: bigint): string {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const frac = (abs % MICRO).toString().padStart(6, "0").replace(/0{1,4}$/, "");
  return `${neg ? "-" : ""}${abs / MICRO}.${frac}`;
}

/** `a / b` as text with two decimals, rounded down ("0.53"). `b` must be above zero. */
export function ratio2(a: bigint, b: bigint): string {
  if (b <= 0n) throw new Error("a ratio needs a divisor above zero");
  const hundredths = (a * 100n) / b;
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}`;
}
