/**
 * The budget engine, hosting-only mode. Pure functions over micro-USD bigints: the caller reads
 * the balance and the saved state, and this module says what the runway is, what it WOULD pay and
 * when, and what the OpenRouter budget is. It pays nothing and has no way to.
 *
 *   H = the sum of the monthly obligations        C = B / H   (months of cover)
 *   GREEN  C >= 3      YELLOW  C >= 1      RED  C >= 0.25
 *   ZERO   below that, or when the next tier 1 bill can't be paid
 *
 * A move to a worse mode applies at once. A move to a better one needs the better condition to
 * hold for 72 hours, as seen by successive runs.
 */
import { isRecord, readJson } from "./files.js";
import { formatUsd, parseUsd, ratio2 } from "./money.js";

export type Mode = "GREEN" | "YELLOW" | "RED" | "ZERO";
const RANK: Record<Mode, number> = { ZERO: 0, RED: 1, YELLOW: 2, GREEN: 3 };
const MODES: readonly Mode[] = ["ZERO", "RED", "YELLOW", "GREEN"];

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** How long a better mode must hold before it applies. */
export const HYSTERESIS_MS = 72 * HOUR_MS;
/** A bill would be paid this long before it is due. */
export const PAY_LEAD_DAYS = 7;
/** A tier N+1 bill waits while a tier N bill due within this many days is unfunded. */
export const BLOCK_WINDOW_DAYS = 30;

/** The highest tier each mode pays. */
const MAX_TIER: Record<Mode, number> = { GREEN: 4, YELLOW: 4, RED: 2, ZERO: 1 };

/** OpenRouter: the share of surplus above one month of hosting, per month. */
export const ALPHA_NUM = 20n;
export const ALPHA_DEN = 100n;
const OPENROUTER_CAP: Record<Mode, bigint> = { GREEN: parseUsd("150"), YELLOW: parseUsd("25"), RED: 0n, ZERO: 0n };
/** A rise moves this fraction of the way to the target, once a UTC day. */
const SMOOTH_NUM = 3n;
const SMOOTH_DEN = 10n;

export interface Obligation {
  id: string;
  service: string;
  tier: number;
  monthlyMicro: bigint;
  /** Recurs on this day of each month (UTC). */
  dueDay?: number;
  /** Recurs monthly from this date (YYYY-MM-DD). */
  nextDue?: string;
  source: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads and checks `obligations.json`. Throws on anything it doesn't understand. */
export function parseObligations(raw: unknown): Obligation[] {
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.obligations)) throw new Error("the obligations file must be {\"v\":1,\"obligations\":[…]}");
  const seen = new Set<string>();
  return raw.obligations.map((o: unknown, i: number) => {
    const where = `obligation ${i + 1}`;
    if (!isRecord(o)) throw new Error(`${where} isn't an object`);
    if (typeof o.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(o.id) || seen.has(o.id)) throw new Error(`${where} needs a unique id of lowercase letters, digits and dashes`);
    seen.add(o.id);
    if (typeof o.service !== "string" || o.service === "") throw new Error(`${where} needs a service`);
    if (typeof o.tier !== "number" || !Number.isInteger(o.tier) || o.tier < 1 || o.tier > 4) throw new Error(`${where} needs a tier from 1 to 4`);
    const monthlyMicro = parseUsd(o.monthlyUsd);
    if (o.dueDay !== undefined && (typeof o.dueDay !== "number" || !Number.isInteger(o.dueDay) || o.dueDay < 1 || o.dueDay > 28)) throw new Error(`${where}'s dueDay must be from 1 to 28`);
    if (o.nextDue !== undefined && (typeof o.nextDue !== "string" || !DATE.test(o.nextDue) || Number.isNaN(Date.parse(`${o.nextDue}T00:00:00Z`)))) throw new Error(`${where}'s nextDue must be a date like 2027-01-10`);
    if (o.dueDay !== undefined && o.nextDue !== undefined) throw new Error(`${where} has both dueDay and nextDue`);
    if (monthlyMicro > 0n && o.dueDay === undefined && o.nextDue === undefined) throw new Error(`${where} costs something, so it needs dueDay or nextDue`);
    return { id: o.id, service: o.service, tier: o.tier, monthlyMicro, dueDay: o.dueDay as number | undefined, nextDue: o.nextDue as string | undefined, source: typeof o.source === "string" ? o.source : "" };
  });
}

export function loadObligations(path: string): Obligation[] {
  const raw = readJson(path);
  if (raw === undefined) throw new Error(`the obligations file (${path}) is missing`);
  return parseObligations(raw);
}

/** H: what a month of everything costs. */
export const hostingMonthly = (obligations: readonly Obligation[]): bigint => obligations.reduce((sum, o) => sum + o.monthlyMicro, 0n);

const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The same day of the month after `ms`'s, clamped to the month's last day. */
function addMonth(ms: number, day: number): number {
  const d = new Date(ms);
  const first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0)).getUTCDate();
  return first + (Math.min(day, last) - 1) * DAY_MS;
}

/** The next day (UTC midnight, today included) the obligation is due, or `null` when it has no charge to schedule. */
export function nextDue(o: Obligation, now: number): number | null {
  const today = dayStart(now);
  if (o.nextDue !== undefined) {
    const start = Date.parse(`${o.nextDue}T00:00:00Z`);
    const day = new Date(start).getUTCDate();
    let due = start;
    while (due < today) due = addMonth(due, day);
    return due;
  }
  if (o.dueDay !== undefined) {
    const d = new Date(today);
    const thisMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), o.dueDay);
    return thisMonth >= today ? thisMonth : addMonth(today, o.dueDay);
  }
  return null;
}

/** The mode the balance gives right now, before hysteresis. */
export function rawMode(balance: bigint, obligations: readonly Obligation[], now: number): Mode {
  const h = hostingMonthly(obligations);
  if (h <= 0n) throw new Error("the obligations add up to nothing: there is no month of hosting to measure cover against");
  const tier1 = obligations.filter((o) => o.tier === 1 && o.monthlyMicro > 0n).sort((a, b) => (nextDue(a, now) ?? Infinity) - (nextDue(b, now) ?? Infinity));
  if (tier1.length > 0 && tier1[0].monthlyMicro > balance) return "ZERO";
  if (balance >= 3n * h) return "GREEN";
  if (balance >= h) return "YELLOW";
  if (4n * balance >= h) return "RED";
  return "ZERO";
}

/** What is kept between runs. Amounts are text. */
export interface BudgetState {
  v: 1;
  mode: Mode;
  /** A better mode waiting out its 72 hours: the worst of the better modes seen since `since`. */
  pending: { mode: Mode; since: number } | null;
  /** A(t), micro-USD a month. */
  openrouterMicro: string;
  /** The UTC day A(t) last rose. */
  openrouterDay: string | null;
  at: number;
}

export function parseBudgetState(raw: unknown): BudgetState {
  const bad = () => new Error("the budget state file isn't one this engine wrote: move it aside to start from the balance alone");
  if (!isRecord(raw) || raw.v !== 1 || typeof raw.mode !== "string" || !MODES.includes(raw.mode as Mode)) throw bad();
  if (typeof raw.openrouterMicro !== "string" || !/^\d{1,18}$/.test(raw.openrouterMicro)) throw bad();
  if (raw.openrouterDay !== null && (typeof raw.openrouterDay !== "string" || !DATE.test(raw.openrouterDay))) throw bad();
  if (typeof raw.at !== "number" || !Number.isSafeInteger(raw.at)) throw bad();
  let pending: BudgetState["pending"] = null;
  if (raw.pending !== null) {
    const p = raw.pending;
    if (!isRecord(p) || typeof p.mode !== "string" || !MODES.includes(p.mode as Mode) || typeof p.since !== "number" || !Number.isSafeInteger(p.since)) throw bad();
    pending = { mode: p.mode as Mode, since: p.since };
  }
  return { v: 1, mode: raw.mode as Mode, pending, openrouterMicro: raw.openrouterMicro, openrouterDay: raw.openrouterDay as string | null, at: raw.at };
}

export type BillAction = "would_pay" | "unfunded" | "shed" | "held" | "no_charge";

export interface Bill {
  id: string;
  service: string;
  tier: number;
  amountMicro: bigint;
  /** UTC midnight, or `null` for an obligation with no charge to schedule. */
  due: number | null;
  /** When it would be paid: 7 days before it is due, or today if that has passed. */
  payOn: number | null;
  action: BillAction;
  /** For `unfunded`: how much is missing. */
  shortMicro: bigint;
  reason: string;
}

export interface OpenRouterBudget {
  surplusMicro: bigint;
  rawMicro: bigint;
  capMicro: bigint;
  targetMicro: bigint;
  /** A(t): the monthly budget in force. */
  monthlyMicro: bigint;
  dailyMicro: bigint;
  burstMicro: bigint;
}

export interface Budget {
  hostingOnly: true;
  balanceMicro: bigint;
  hostingMonthlyMicro: bigint;
  /** C, two decimals, rounded down. */
  coverMonths: string;
  rawMode: Mode;
  /** The mode in force, after hysteresis. */
  mode: Mode;
  pending: BudgetState["pending"];
  /** When the pending mode would apply, if it keeps holding. */
  pendingAppliesAt: number | null;
  /** What YELLOW and GREEN need. */
  yellowAtMicro: bigint;
  greenAtMicro: bigint;
  bills: Bill[];
  wouldPayMicro: bigint;
  /** What the queue leaves unspent. */
  heldMicro: bigint;
  openrouter: OpenRouterBudget;
  /** Always 0: this engine pays nothing. */
  paidMicro: 0n;
}

export interface BudgetInput {
  balanceMicro: bigint;
  obligations: readonly Obligation[];
  now: number;
  prev?: BudgetState;
  /** Q: spends already queued. Zero in hosting-only mode. */
  queuedMicro?: bigint;
}

const worse = (a: Mode, b: Mode): Mode => (RANK[a] <= RANK[b] ? a : b);

/** The mode in force and what waits, given the last state. */
export function applyHysteresis(raw: Mode, prev: BudgetState | undefined, now: number): { mode: Mode; pending: BudgetState["pending"] } {
  if (prev === undefined) return { mode: raw, pending: null };
  if (RANK[raw] <= RANK[prev.mode]) return { mode: raw, pending: null };
  // Better than the mode in force. A clock that went backwards restarts the wait.
  let p = prev.pending !== null && prev.pending.since <= now && RANK[prev.pending.mode] > RANK[prev.mode] ? prev.pending : null;
  p = p === null ? { mode: raw, since: now } : { mode: worse(p.mode, raw), since: p.since };
  if (now - p.since < HYSTERESIS_MS) return { mode: prev.mode, pending: p };
  return { mode: p.mode, pending: RANK[raw] > RANK[p.mode] ? { mode: raw, since: now } : null };
}

/** The bills in the order they would be paid (tier, then due date), and what would happen to each. */
export function billQueue(balance: bigint, obligations: readonly Obligation[], mode: Mode, now: number): Bill[] {
  const today = dayStart(now);
  const rows = obligations.map((o) => ({ o, due: nextDue(o, now) })).sort((a, b) => a.o.tier - b.o.tier || (a.due ?? Infinity) - (b.due ?? Infinity) || a.o.id.localeCompare(b.o.id));
  let remaining = balance;
  let blockedAbove: number | null = null;
  return rows.map(({ o, due }) => {
    const base = { id: o.id, service: o.service, tier: o.tier, amountMicro: o.monthlyMicro, due, payOn: due === null ? null : Math.max(today, due - PAY_LEAD_DAYS * DAY_MS), shortMicro: 0n };
    if (o.monthlyMicro === 0n || due === null) return { ...base, payOn: null, action: "no_charge" as const, reason: "nothing to pay at list price" };
    if (o.tier > MAX_TIER[mode]) return { ...base, payOn: null, action: "shed" as const, reason: `${mode} pays tiers 1 to ${MAX_TIER[mode]} only` };
    if (blockedAbove !== null && o.tier > blockedAbove) return { ...base, payOn: null, action: "held" as const, reason: `a tier ${blockedAbove} bill due within ${BLOCK_WINDOW_DAYS} days is unfunded` };
    if (remaining >= o.monthlyMicro) {
      remaining -= o.monthlyMicro;
      return { ...base, action: "would_pay" as const, reason: "funded" };
    }
    if (due - today <= BLOCK_WINDOW_DAYS * DAY_MS) blockedAbove = blockedAbove === null ? o.tier : Math.min(blockedAbove, o.tier);
    return { ...base, payOn: null, action: "unfunded" as const, shortMicro: o.monthlyMicro - remaining, reason: `short by ${formatUsd(o.monthlyMicro - remaining)} USD` };
  });
}

/** The OpenRouter budget: 20% of the surplus above one month of hosting, capped by mode, cuts at once, rises smoothed. */
export function openrouterBudget(balance: bigint, hosting: bigint, mode: Mode, prev: BudgetState | undefined, now: number, queued = 0n): { budget: OpenRouterBudget; day: string | null } {
  const surplus = balance - hosting - queued;
  const surplusMicro = surplus > 0n ? surplus : 0n;
  const rawMicro = (surplusMicro * ALPHA_NUM) / ALPHA_DEN;
  const capMicro = OPENROUTER_CAP[mode];
  const targetMicro = rawMicro < capMicro ? rawMicro : capMicro;
  const before = prev === undefined ? 0n : BigInt(prev.openrouterMicro);
  const today = isoDay(now);
  let monthlyMicro: bigint;
  let day = prev?.openrouterDay ?? null;
  if (targetMicro <= before) monthlyMicro = targetMicro;
  else if (day === today) monthlyMicro = before;
  else {
    monthlyMicro = before + ((targetMicro - before) * SMOOTH_NUM) / SMOOTH_DEN;
    day = today;
  }
  const dailyMicro = monthlyMicro / 30n;
  return { budget: { surplusMicro, rawMicro, capMicro, targetMicro, monthlyMicro, dailyMicro, burstMicro: dailyMicro * 2n }, day };
}

/** One run of the engine. Returns what to report and the state to save. */
export function computeBudget(input: BudgetInput): { budget: Budget; state: BudgetState } {
  const { balanceMicro, obligations, now, prev } = input;
  if (balanceMicro < 0n) throw new Error("a balance can't be below zero");
  const h = hostingMonthly(obligations);
  const raw = rawMode(balanceMicro, obligations, now);
  const { mode, pending } = applyHysteresis(raw, prev, now);
  const bills = billQueue(balanceMicro, obligations, mode, now);
  const wouldPayMicro = bills.reduce((sum, b) => (b.action === "would_pay" ? sum + b.amountMicro : sum), 0n);
  const { budget: openrouter, day } = openrouterBudget(balanceMicro, h, mode, prev, now, input.queuedMicro ?? 0n);
  const budget: Budget = {
    hostingOnly: true,
    balanceMicro,
    hostingMonthlyMicro: h,
    coverMonths: ratio2(balanceMicro, h),
    rawMode: raw,
    mode,
    pending,
    pendingAppliesAt: pending === null ? null : pending.since + HYSTERESIS_MS,
    yellowAtMicro: h,
    greenAtMicro: 3n * h,
    bills,
    wouldPayMicro,
    heldMicro: balanceMicro - wouldPayMicro,
    openrouter,
    paidMicro: 0n,
  };
  return { budget, state: { v: 1, mode, pending, openrouterMicro: openrouter.monthlyMicro.toString(), openrouterDay: day, at: now } };
}
