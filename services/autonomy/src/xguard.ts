/**
 * The X API guard. Every call to the X API, from any future phase, must first be authorized
 * here. The guard holds hard caps (posts a day, minutes between posts, calls a day and a month,
 * estimated spend a month), keeps its counters in a local JSON file written atomically, and
 * fails closed: a missing or unreadable config, a missing or corrupt counter file, a clock that
 * went backwards, a call kind with no price, or any cap reached all refuse the call.
 *
 * In phase 0 every call is refused with reason "shadow" before anything else is looked at.
 *
 * The guard never reads, holds or sees an X credential, and it sends nothing: it only answers
 * "may this call be made", and counts the call when the answer is yes. `CODE_PHASE_CEILING` is a
 * second lock: a config file asking for a phase above what this code was built for is refused.
 */
import { existsSync } from "node:fs";
import { isRecord, readJson, writeAtomic } from "./files.js";
import { formatUsd, parseUsd } from "./money.js";

/** The highest phase this build allows, whatever the config file says. Raising it is a code change. */
export const CODE_PHASE_CEILING = 0;

export interface XGuardConfig {
  phase: number;
  maxPostsPerDay: number;
  minMinutesBetweenPosts: number;
  maxApiCallsPerDay: number;
  maxApiCallsPerMonth: number;
  maxEstimatedSpendMicroPerMonth: bigint;
  /** Estimated cost of one call of each kind, micro-USD. A kind that isn't here is refused. */
  costMicro: Readonly<Record<string, bigint>>;
}

/** The defaults the checked-in config file states. */
export const DEFAULT_CAPS = { maxPostsPerDay: 3, minMinutesBetweenPosts: 240, maxApiCallsPerDay: 20, maxApiCallsPerMonth: 300, maxEstimatedSpendUsdPerMonth: "5.00" } as const;

export type RefusalReason =
  | "shadow"
  | "config_missing"
  | "config_invalid"
  | "phase_not_built"
  | "unknown_call_kind"
  | "counters_missing"
  | "counters_corrupt"
  | "clock_backwards"
  | "posts_per_day"
  | "post_spacing"
  | "calls_per_day"
  | "calls_per_month"
  | "spend_per_month"
  | "counter_write_failed";

export type Decision = { allowed: true; kind: string; costMicro: bigint } | { allowed: false; kind: string; reason: RefusalReason; detail: string };

interface Counters {
  v: 1;
  /** UTC day and month the counts below are for. */
  day: string;
  month: string;
  postsToday: number;
  callsToday: number;
  callsMonth: number;
  spendMicroMonth: string;
  lastPostAt: number | null;
  /** The latest time the guard has seen: a clock before it is refused. */
  lastSeenAt: number;
}

const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Reads a guard config. Throws on anything missing or out of shape: there are no silent defaults. */
export function parseXGuardConfig(raw: unknown): XGuardConfig {
  if (!isRecord(raw) || raw.v !== 1) throw new Error("the X guard config must be {\"v\":1,…}");
  for (const k of ["phase", "maxPostsPerDay", "minMinutesBetweenPosts", "maxApiCallsPerDay", "maxApiCallsPerMonth"] as const) if (!count(raw[k])) throw new Error(`the X guard config needs ${k}, a whole number`);
  if (!isRecord(raw.costPerCallUsd) || Object.keys(raw.costPerCallUsd).length === 0) throw new Error("the X guard config needs costPerCallUsd");
  const costMicro: Record<string, bigint> = {};
  for (const [kind, usd] of Object.entries(raw.costPerCallUsd)) {
    if (!/^[a-z_]{1,32}$/.test(kind)) throw new Error(`${JSON.stringify(kind)} isn't a call kind`);
    costMicro[kind] = parseUsd(usd);
  }
  return {
    phase: raw.phase as number,
    maxPostsPerDay: raw.maxPostsPerDay as number,
    minMinutesBetweenPosts: raw.minMinutesBetweenPosts as number,
    maxApiCallsPerDay: raw.maxApiCallsPerDay as number,
    maxApiCallsPerMonth: raw.maxApiCallsPerMonth as number,
    maxEstimatedSpendMicroPerMonth: parseUsd(raw.maxEstimatedSpendUsdPerMonth),
    costMicro,
  };
}

function parseCounters(raw: unknown): Counters {
  const bad = new Error("corrupt");
  if (!isRecord(raw) || raw.v !== 1) throw bad;
  if (typeof raw.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.day) || typeof raw.month !== "string" || !/^\d{4}-\d{2}$/.test(raw.month)) throw bad;
  if (!count(raw.postsToday) || !count(raw.callsToday) || !count(raw.callsMonth) || !count(raw.lastSeenAt)) throw bad;
  if (typeof raw.spendMicroMonth !== "string" || !/^\d{1,18}$/.test(raw.spendMicroMonth)) throw bad;
  if (raw.lastPostAt !== null && !count(raw.lastPostAt)) throw bad;
  return { v: 1, day: raw.day, month: raw.month, postsToday: raw.postsToday, callsToday: raw.callsToday, callsMonth: raw.callsMonth, spendMicroMonth: raw.spendMicroMonth, lastPostAt: raw.lastPostAt as number | null, lastSeenAt: raw.lastSeenAt };
}

export interface XGuardOptions {
  /** The config file. Read on every call, so an edit applies at once and a deleted file refuses at once. */
  configPath: string;
  /** The counter file. It must exist: `initCounters` makes it, once, by hand. */
  counterPath: string;
  now?: () => number;
  /** For tests only. The default is `CODE_PHASE_CEILING`. */
  phaseCeiling?: number;
}

/** Makes a new, zeroed counter file. Refuses to replace one: counters are never reset by code. */
export function initCounters(path: string, now: number = Date.now()): void {
  if (existsSync(path)) throw new Error(`${path} exists: the guard's counters are never reset`);
  const iso = new Date(now).toISOString();
  const c: Counters = { v: 1, day: iso.slice(0, 10), month: iso.slice(0, 7), postsToday: 0, callsToday: 0, callsMonth: 0, spendMicroMonth: "0", lastPostAt: null, lastSeenAt: now };
  writeAtomic(path, JSON.stringify(c) + "\n");
}

export class XGuard {
  private readonly now: () => number;
  private readonly ceiling: number;

  constructor(private readonly opts: XGuardOptions) {
    this.now = opts.now ?? Date.now;
    this.ceiling = opts.phaseCeiling ?? CODE_PHASE_CEILING;
  }

  private config(): XGuardConfig | Extract<Decision, { allowed: false }>["reason"] {
    let raw: unknown;
    try {
      raw = readJson(this.opts.configPath);
    } catch {
      return "config_invalid";
    }
    if (raw === undefined) return "config_missing";
    try {
      return parseXGuardConfig(raw);
    } catch {
      return "config_invalid";
    }
  }

  /**
   * May one call of this kind ("post", "delete", "read") be made now? A yes is counted before it
   * is returned, so a caller that then fails to make the call has still used its allowance.
   */
  authorize(kind: string): Decision {
    const refuse = (reason: RefusalReason, detail: string): Decision => ({ allowed: false, kind, reason, detail });
    const config = this.config();
    if (config === "config_missing") return refuse(config, "the X guard config file is missing");
    if (typeof config === "string") return refuse("config_invalid", "the X guard config file can't be read as a config");
    if (config.phase === 0) return refuse("shadow", "phase 0: nothing is sent to X");
    if (config.phase > this.ceiling) return refuse("phase_not_built", `the config asks for phase ${config.phase}, and this build stops at phase ${this.ceiling}`);
    const cost = Object.hasOwn(config.costMicro, kind) ? config.costMicro[kind] : undefined;
    if (cost === undefined) return refuse("unknown_call_kind", `no estimated cost is configured for ${JSON.stringify(kind)}`);

    let c: Counters;
    try {
      const raw = readJson(this.opts.counterPath);
      if (raw === undefined) return refuse("counters_missing", "the counter file is missing: without it nothing is known about what was already sent");
      c = parseCounters(raw);
    } catch {
      return refuse("counters_corrupt", "the counter file can't be read as counters");
    }

    const now = this.now();
    if (!Number.isSafeInteger(now) || now < c.lastSeenAt) return refuse("clock_backwards", "the clock is behind the last call the guard saw");
    const iso = new Date(now).toISOString();
    const [day, month] = [iso.slice(0, 10), iso.slice(0, 7)];
    if (day < c.day || month < c.month) return refuse("clock_backwards", "the clock is behind the counters' day");
    if (month !== c.month) c = { ...c, month, callsMonth: 0, spendMicroMonth: "0" };
    if (day !== c.day) c = { ...c, day, postsToday: 0, callsToday: 0 };

    if (c.callsToday + 1 > config.maxApiCallsPerDay) return refuse("calls_per_day", `${c.callsToday} calls today: the cap is ${config.maxApiCallsPerDay}`);
    if (c.callsMonth + 1 > config.maxApiCallsPerMonth) return refuse("calls_per_month", `${c.callsMonth} calls this month: the cap is ${config.maxApiCallsPerMonth}`);
    const spend = BigInt(c.spendMicroMonth) + cost;
    if (spend > config.maxEstimatedSpendMicroPerMonth) return refuse("spend_per_month", `this call would bring the month's estimated spend to ${formatUsd(spend)} USD: the cap is ${formatUsd(config.maxEstimatedSpendMicroPerMonth)}`);
    if (kind === "post") {
      if (c.postsToday + 1 > config.maxPostsPerDay) return refuse("posts_per_day", `${c.postsToday} posts today: the cap is ${config.maxPostsPerDay}`);
      if (c.lastPostAt !== null && now - c.lastPostAt < config.minMinutesBetweenPosts * 60_000) return refuse("post_spacing", `the last post was under ${config.minMinutesBetweenPosts} minutes ago`);
    }

    const next: Counters = { ...c, callsToday: c.callsToday + 1, callsMonth: c.callsMonth + 1, spendMicroMonth: spend.toString(), postsToday: c.postsToday + (kind === "post" ? 1 : 0), lastPostAt: kind === "post" ? now : c.lastPostAt, lastSeenAt: now };
    try {
      writeAtomic(this.opts.counterPath, JSON.stringify(next) + "\n");
    } catch {
      return refuse("counter_write_failed", "the counter file couldn't be written, so the call isn't counted and isn't allowed");
    }
    return { allowed: true, kind, costMicro: cost };
  }

  /** What the guard would say to each call kind right now, without counting anything. For reports. */
  status(kinds: readonly string[] = ["post", "delete", "read"]): { phase: number | null; caps: Record<string, string | number> | null; decisions: { kind: string; allowed: boolean; reason: string }[] } {
    const config = this.config();
    if (typeof config === "string") return { phase: null, caps: null, decisions: kinds.map((kind) => ({ kind, allowed: false, reason: config })) };
    const caps = { maxPostsPerDay: config.maxPostsPerDay, minMinutesBetweenPosts: config.minMinutesBetweenPosts, maxApiCallsPerDay: config.maxApiCallsPerDay, maxApiCallsPerMonth: config.maxApiCallsPerMonth, maxEstimatedSpendUsdPerMonth: formatUsd(config.maxEstimatedSpendMicroPerMonth) };
    if (config.phase === 0) return { phase: 0, caps, decisions: kinds.map((kind) => ({ kind, allowed: false, reason: "shadow" })) };
    if (config.phase > this.ceiling) return { phase: config.phase, caps, decisions: kinds.map((kind) => ({ kind, allowed: false, reason: "phase_not_built" })) };
    return { phase: config.phase, caps, decisions: kinds.map((kind) => ({ kind, allowed: false, reason: "not_asked" })) };
  }
}
