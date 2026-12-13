// The X API guard, offline: phase 0 refuses everything, every cap refuses at its line, and every
// broken input (config, counters, clock) refuses rather than allows.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CODE_PHASE_CEILING, DEFAULT_CAPS, XGuard, initCounters, parseXGuardConfig, type Decision } from "../src/xguard.js";
import { tempDir } from "./fake.js";

const CHECKED_IN = new URL("../config/x-guard.json", import.meta.url).pathname;
const T0 = Date.parse("2026-12-13T08:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;

/** A guard in phase 1 (which only a test can reach), with its clock in the test's hands. */
function live(over: Record<string, unknown> = {}, opts: { init?: boolean; phaseCeiling?: number } = {}) {
  const { dir, done } = tempDir("autonomy-xguard-");
  const configPath = join(dir, "x-guard.json");
  const counterPath = join(dir, "counters.json");
  const config = { ...(JSON.parse(readFileSync(CHECKED_IN, "utf8")) as Record<string, unknown>), phase: 1, ...over };
  writeFileSync(configPath, JSON.stringify(config));
  const clock = { now: T0 };
  if (opts.init !== false) initCounters(counterPath, T0);
  const guard = new XGuard({ configPath, counterPath, now: () => clock.now, phaseCeiling: opts.phaseCeiling ?? 1 });
  const counters = () => JSON.parse(readFileSync(counterPath, "utf8")) as Record<string, unknown>;
  return { guard, clock, configPath, counterPath, counters, dir, done };
}

const reason = (d: Decision) => (d.allowed ? "allowed" : d.reason);

test("the checked-in config is phase 0 with the default caps", () => {
  const c = parseXGuardConfig(JSON.parse(readFileSync(CHECKED_IN, "utf8")));
  assert.equal(c.phase, 0);
  assert.deepEqual([c.maxPostsPerDay, c.minMinutesBetweenPosts, c.maxApiCallsPerDay, c.maxApiCallsPerMonth, c.maxEstimatedSpendMicroPerMonth], [3, 240, 20, 300, 5_000_000n]);
  assert.deepEqual(DEFAULT_CAPS, { maxPostsPerDay: 3, minMinutesBetweenPosts: 240, maxApiCallsPerDay: 20, maxApiCallsPerMonth: 300, maxEstimatedSpendUsdPerMonth: "5.00" });
  assert.equal(CODE_PHASE_CEILING, 0);
});

test("phase 0: every call is refused with reason shadow, and nothing is read or written", () => {
  const { dir, done } = tempDir("autonomy-xguard-");
  try {
    const counterPath = join(dir, "counters.json");
    const guard = new XGuard({ configPath: CHECKED_IN, counterPath, now: () => T0 });
    for (const kind of ["post", "delete", "read", "anything"]) {
      const d = guard.authorize(kind);
      assert.equal(d.allowed, false);
      assert.equal(reason(d), "shadow");
    }
    assert.deepEqual(guard.status().decisions, [{ kind: "post", allowed: false, reason: "shadow" }, { kind: "delete", allowed: false, reason: "shadow" }, { kind: "read", allowed: false, reason: "shadow" }]);
    assert.ok(!existsSync(counterPath));
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    done();
  }
});

test("a config above the phase this build allows is refused, whatever its caps", () => {
  const g = live({ phase: 1 });
  try {
    // Without the test override the ceiling is 0: phase 1 in a file is not enough.
    const real = new XGuard({ configPath: g.configPath, counterPath: g.counterPath, now: () => T0 });
    assert.equal(reason(real.authorize("post")), "phase_not_built");
    assert.equal(real.status().decisions[0].reason, "phase_not_built");
    assert.equal(g.counters().callsToday, 0);
  } finally {
    g.done();
  }
});

test("an allowed call is counted before it is returned", () => {
  const g = live();
  try {
    const d = g.guard.authorize("post");
    assert.deepEqual(d, { allowed: true, kind: "post", costMicro: 50_000n });
    assert.deepEqual(g.counters(), { v: 1, day: "2026-12-13", month: "2026-12", postsToday: 1, callsToday: 1, callsMonth: 1, spendMicroMonth: "50000", lastPostAt: T0, lastSeenAt: T0 });
    // No temporary file is left behind by the atomic write.
    assert.deepEqual(readdirSync(g.dir).sort(), ["counters.json", "x-guard.json"]);
  } finally {
    g.done();
  }
});

test("cap: at most 3 posts a day", () => {
  const g = live({ minMinutesBetweenPosts: 0 });
  try {
    for (let i = 0; i < 3; i++) assert.equal(reason(g.guard.authorize("post")), "allowed");
    assert.equal(reason(g.guard.authorize("post")), "posts_per_day");
    assert.equal(g.counters().postsToday, 3);
    // Other calls still fit, and the next UTC day starts a new count.
    assert.equal(reason(g.guard.authorize("read")), "allowed");
    g.clock.now = Date.parse("2026-12-14T00:00:01Z");
    assert.equal(reason(g.guard.authorize("post")), "allowed");
    assert.equal(g.counters().postsToday, 1);
  } finally {
    g.done();
  }
});

test("cap: at least 240 minutes between posts, across midnight too", () => {
  const g = live();
  try {
    assert.equal(reason(g.guard.authorize("post")), "allowed");
    g.clock.now = T0 + 239 * MIN;
    assert.equal(reason(g.guard.authorize("post")), "post_spacing");
    g.clock.now = T0 + 240 * MIN;
    assert.equal(reason(g.guard.authorize("post")), "allowed");
    // 22:00, then 00:30 the next day: a new day's count, and still too close.
    g.clock.now = Date.parse("2026-12-13T22:00:00Z");
    assert.equal(reason(g.guard.authorize("post")), "allowed");
    g.clock.now = Date.parse("2026-12-14T00:30:00Z");
    assert.equal(reason(g.guard.authorize("post")), "post_spacing");
  } finally {
    g.done();
  }
});

test("cap: at most 20 API calls a day", () => {
  const g = live();
  try {
    for (let i = 0; i < 20; i++) assert.equal(reason(g.guard.authorize("read")), "allowed");
    assert.equal(reason(g.guard.authorize("read")), "calls_per_day");
    assert.equal(reason(g.guard.authorize("post")), "calls_per_day");
    assert.equal(g.counters().callsToday, 20);
  } finally {
    g.done();
  }
});

test("cap: at most 300 API calls a month", () => {
  const g = live({ maxApiCallsPerDay: 1_000, costPerCallUsd: { read: "0" } });
  try {
    for (let i = 0; i < 300; i++) assert.equal(reason(g.guard.authorize("read")), "allowed");
    assert.equal(reason(g.guard.authorize("read")), "calls_per_month");
    // Still refused later in the month, and allowed again in the next one.
    g.clock.now = Date.parse("2026-12-31T23:59:59Z");
    assert.equal(reason(g.guard.authorize("read")), "calls_per_month");
    g.clock.now = Date.parse("2027-01-01T00:00:00Z");
    assert.equal(reason(g.guard.authorize("read")), "allowed");
    assert.deepEqual([g.counters().callsMonth, g.counters().month], [1, "2027-01"]);
  } finally {
    g.done();
  }
});

test("cap: at most 5.00 USD of estimated spend a month", () => {
  const g = live({ maxApiCallsPerDay: 1_000, maxApiCallsPerMonth: 1_000, costPerCallUsd: { read: "0.40", post: "5.01" } });
  try {
    // One call that alone is over the cap never goes.
    assert.equal(reason(g.guard.authorize("post")), "spend_per_month");
    for (let i = 0; i < 12; i++) assert.equal(reason(g.guard.authorize("read")), "allowed");
    assert.equal(g.counters().spendMicroMonth, "4800000");
    assert.equal(reason(g.guard.authorize("read")), "spend_per_month");
    assert.equal(g.counters().spendMicroMonth, "4800000");
  } finally {
    g.done();
  }
});

test("a call kind with no configured cost is refused", () => {
  const g = live();
  try {
    for (const kind of ["dm", "follow", "toString", "__proto__", ""]) assert.equal(reason(g.guard.authorize(kind)), "unknown_call_kind");
    assert.equal(g.counters().callsToday, 0);
  } finally {
    g.done();
  }
});

test("fail closed: a missing counter file", () => {
  const g = live({}, { init: false });
  try {
    assert.equal(reason(g.guard.authorize("post")), "counters_missing");
    // The guard doesn't make one: counters are started by hand, once.
    assert.ok(!existsSync(g.counterPath));
    initCounters(g.counterPath, T0);
    assert.throws(() => initCounters(g.counterPath, T0), /never reset/);
    assert.equal(reason(g.guard.authorize("post")), "allowed");
    rmSync(g.counterPath);
    assert.equal(reason(g.guard.authorize("read")), "counters_missing");
  } finally {
    g.done();
  }
});

test("fail closed: a corrupt counter file", () => {
  const g = live();
  try {
    const goodCounters = readFileSync(g.counterPath, "utf8");
    const parsed = JSON.parse(goodCounters) as Record<string, unknown>;
    for (const text of ["", "{", "null", "[]", "{}", JSON.stringify({ ...parsed, v: 2 }), JSON.stringify({ ...parsed, callsToday: -1 }), JSON.stringify({ ...parsed, callsToday: "0" }), JSON.stringify({ ...parsed, postsToday: 1.5 }), JSON.stringify({ ...parsed, spendMicroMonth: 0 }), JSON.stringify({ ...parsed, day: "today" }), JSON.stringify({ ...parsed, lastPostAt: "never" }), goodCounters.slice(0, 40)]) {
      writeFileSync(g.counterPath, text);
      assert.equal(reason(g.guard.authorize("post")), "counters_corrupt", JSON.stringify(text));
      // A refusal never repairs or replaces the file.
      assert.equal(readFileSync(g.counterPath, "utf8"), text);
    }
  } finally {
    g.done();
  }
});

test("fail closed: a missing or broken config", () => {
  const g = live();
  try {
    const goodConfig = JSON.parse(readFileSync(g.configPath, "utf8")) as Record<string, unknown>;
    const without = (k: string) => Object.fromEntries(Object.entries(goodConfig).filter(([key]) => key !== k));
    for (const c of ["{", "null", JSON.stringify(without("phase")), JSON.stringify(without("maxPostsPerDay")), JSON.stringify(without("maxEstimatedSpendUsdPerMonth")), JSON.stringify(without("costPerCallUsd")), JSON.stringify({ ...goodConfig, maxApiCallsPerDay: "20" }), JSON.stringify({ ...goodConfig, maxEstimatedSpendUsdPerMonth: 5 }), JSON.stringify({ ...goodConfig, costPerCallUsd: { post: 0.05 } }), JSON.stringify({ ...goodConfig, costPerCallUsd: {} }), JSON.stringify({ ...goodConfig, phase: -1 })]) {
      writeFileSync(g.configPath, c);
      assert.equal(reason(g.guard.authorize("post")), "config_invalid", c);
    }
    rmSync(g.configPath);
    assert.equal(reason(g.guard.authorize("post")), "config_missing");
    assert.deepEqual(g.guard.status().decisions.map((d) => d.reason), ["config_missing", "config_missing", "config_missing"]);
    assert.equal(g.counters().callsToday, 0);
  } finally {
    g.done();
  }
});

test("fail closed: a clock that went backwards", () => {
  const g = live();
  try {
    g.clock.now = T0 + 5 * HOUR;
    assert.equal(reason(g.guard.authorize("read")), "allowed");
    g.clock.now = T0 + 5 * HOUR - 1;
    assert.equal(reason(g.guard.authorize("read")), "clock_backwards");
    // A day back would otherwise reset the day's counts.
    g.clock.now = T0 - 24 * HOUR;
    assert.equal(reason(g.guard.authorize("post")), "clock_backwards");
    g.clock.now = Number.NaN;
    assert.equal(reason(g.guard.authorize("post")), "clock_backwards");
    assert.equal(g.counters().callsToday, 1);
    g.clock.now = T0 + 5 * HOUR;
    assert.equal(reason(g.guard.authorize("read")), "allowed");
  } finally {
    g.done();
  }
});

test("fail closed: counters that can't be written", { skip: process.getuid?.() === 0 }, () => {
  const g = live();
  try {
    chmodSync(g.dir, 0o500);
    assert.equal(reason(g.guard.authorize("post")), "counter_write_failed");
    chmodSync(g.dir, 0o700);
    assert.equal(g.counters().callsToday, 0);
  } finally {
    chmodSync(g.dir, 0o700);
    g.done();
  }
});

test("the guard's source reads no credential and has no way to send", () => {
  const src = readFileSync(new URL("../src/xguard.ts", import.meta.url), "utf8");
  for (const word of ["process.env", "fetch(", "node:http", "node:https", "node:net", "Bearer", "api.x.com", "api.twitter.com"]) assert.ok(!src.includes(word), word);
});
