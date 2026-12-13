// The budget engine, offline: the checked-in obligations, the runway modes, the 72-hour wait,
// the bill queue and the OpenRouter formula, against the design's worked examples.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HOUR_MS, applyHysteresis, billQueue, computeBudget, hostingMonthly, isoDay, loadObligations, nextDue, openrouterBudget, parseBudgetState, parseObligations, rawMode, type BudgetState, type Mode } from "../src/budget.js";
import { parseUsd } from "../src/money.js";

const OBLIGATIONS = loadObligations(new URL("../config/obligations.json", import.meta.url).pathname);
const NOW = Date.parse("2026-12-13T12:00:00Z");
const usd = parseUsd;
const state = (mode: Mode, over: Partial<BudgetState> = {}): BudgetState => ({ v: 1, mode, pending: null, openrouterMicro: "0", openrouterDay: null, at: NOW, ...over });

test("the checked-in obligations are the design's, and a month of them is 38.90", () => {
  assert.equal(hostingMonthly(OBLIGATIONS), usd("38.90"));
  assert.deepEqual(
    OBLIGATIONS.map((o) => [o.id, o.tier, o.monthlyMicro]),
    [["fly-demo", 1, usd("5.00")], ["agentgates-a", 1, usd("14.40")], ["agentgates-b", 2, usd("14.40")], ["fly-donations", 2, usd("2.10")], ["porkbun", 3, usd("3.00")], ["x-api", 4, 0n], ["vercel", 4, 0n]],
  );
  assert.equal(isoDay(nextDue(OBLIGATIONS[1], NOW)!), "2027-01-10");
  assert.equal(isoDay(nextDue(OBLIGATIONS[2], NOW)!), "2027-01-10");
});

test("due dates recur monthly", () => {
  const [fly, vm] = OBLIGATIONS;
  assert.equal(isoDay(nextDue(fly, NOW)!), "2027-01-01");
  assert.equal(isoDay(nextDue(fly, Date.parse("2027-01-01T08:00:00Z"))!), "2027-01-01");
  assert.equal(isoDay(nextDue(fly, Date.parse("2027-01-02T00:00:00Z"))!), "2027-02-01");
  assert.equal(isoDay(nextDue(vm, Date.parse("2027-01-11T00:00:00Z"))!), "2027-02-10");
  assert.equal(nextDue(OBLIGATIONS[6], NOW), null);
});

test("a bad obligations file is refused", () => {
  const one = (o: object) => ({ v: 1, obligations: [{ id: "a", service: "A", tier: 1, monthlyUsd: "1", dueDay: 1, ...o }] });
  assert.equal(parseObligations(one({})).length, 1);
  assert.throws(() => parseObligations({ v: 2, obligations: [] }), /obligations file/);
  assert.throws(() => parseObligations(one({ monthlyUsd: 14.4 })), /isn't an amount/);
  assert.throws(() => parseObligations(one({ tier: 5 })), /tier/);
  assert.throws(() => parseObligations(one({ dueDay: 31 })), /dueDay/);
  assert.throws(() => parseObligations(one({ dueDay: undefined })), /needs dueDay or nextDue/);
  assert.throws(() => parseObligations(one({ nextDue: "2027-01-10" })), /both/);
  assert.throws(() => parseObligations(one({ dueDay: undefined, nextDue: "January" })), /nextDue/);
});

test("modes follow cover: GREEN at 3 months, YELLOW at 1, RED at a quarter, ZERO below", () => {
  const mode = (text: string) => rawMode(usd(text), OBLIGATIONS, NOW);
  assert.equal(mode("116.70"), "GREEN");
  assert.equal(mode("116.69"), "YELLOW");
  assert.equal(mode("38.90"), "YELLOW");
  assert.equal(mode("38.89"), "RED");
  assert.equal(mode("21"), "RED");
  assert.equal(mode("9.725"), "RED");
  assert.equal(mode("9.72"), "ZERO");
  assert.equal(mode("0"), "ZERO");
});

test("ZERO when the next tier 1 bill can't be paid, whatever the cover", () => {
  // One big tier 1 bill and cover of 0.9 months: RED by cover, ZERO because the bill is unfundable.
  const big = parseObligations({ v: 1, obligations: [{ id: "host", service: "Host", tier: 1, monthlyUsd: "100", dueDay: 1 }] });
  assert.equal(rawMode(usd("90"), big, NOW), "ZERO");
  assert.equal(rawMode(usd("100"), big, NOW), "YELLOW");
  // The next tier 1 bill is the one due first.
  assert.equal(rawMode(usd("9.80"), OBLIGATIONS, NOW), "RED");
  assert.throws(() => rawMode(1n, [], NOW), /add up to nothing/);
});

test("the design's 21 USDC example: RED, tier 1 funded, 1.60 held, tier 2 short by 14.90", () => {
  const { budget, state: next } = computeBudget({ balanceMicro: usd("21"), obligations: OBLIGATIONS, now: NOW });
  assert.equal(budget.coverMonths, "0.53");
  assert.equal(budget.mode, "RED");
  assert.equal(budget.paidMicro, 0n);
  assert.deepEqual(
    budget.bills.map((b) => [b.id, b.action]),
    [["fly-demo", "would_pay"], ["agentgates-a", "would_pay"], ["fly-donations", "unfunded"], ["agentgates-b", "unfunded"], ["porkbun", "shed"], ["vercel", "no_charge"], ["x-api", "no_charge"]],
  );
  assert.equal(budget.wouldPayMicro, usd("19.40"));
  assert.equal(budget.heldMicro, usd("1.60"));
  const tier2 = budget.bills.filter((b) => b.tier === 2);
  assert.equal(tier2.reduce((s, b) => s + b.amountMicro, 0n) - budget.heldMicro, usd("14.90"));
  // Paid 7 days before it is due.
  assert.equal(isoDay(budget.bills[0].payOn!), "2026-12-25");
  assert.equal(isoDay(budget.bills[1].payOn!), "2027-01-03");
  // The OpenRouter budget is 0 below one month of cover.
  assert.equal(budget.openrouter.monthlyMicro, 0n);
  assert.equal(budget.yellowAtMicro, usd("38.90"));
  assert.equal(budget.greenAtMicro, usd("116.70"));
  assert.deepEqual(next, { v: 1, mode: "RED", pending: null, openrouterMicro: "0", openrouterDay: null, at: NOW });
});

test("the queue is tier then due date, and never funds a tier past an unfunded one due within 30 days", () => {
  // YELLOW pays every tier, but 30 USDC stops inside tier 2: tier 3 is held, not paid around it.
  const bills = billQueue(usd("30"), OBLIGATIONS, "YELLOW", NOW);
  assert.deepEqual(bills.map((b) => b.action), ["would_pay", "would_pay", "would_pay", "unfunded", "held", "no_charge", "no_charge"]);
  assert.equal(bills[3].shortMicro, usd("5.90"));
  assert.match(bills[4].reason, /tier 2 bill due within 30 days is unfunded/);
  // Tier order holds within the list, and due dates within a tier.
  for (let i = 1; i < bills.length; i++) assert.ok(bills[i].tier > bills[i - 1].tier || (bills[i].tier === bills[i - 1].tier && (bills[i].due ?? Infinity) >= (bills[i - 1].due ?? Infinity)));
  // ZERO pays tier 1 only, oldest due first.
  assert.deepEqual(billQueue(usd("6"), OBLIGATIONS, "ZERO", NOW).map((b) => b.action), ["would_pay", "unfunded", "shed", "shed", "shed", "no_charge", "no_charge"]);
  // Everything funded in GREEN.
  assert.ok(billQueue(usd("500"), OBLIGATIONS, "GREEN", NOW).every((b) => b.action === "would_pay" || b.action === "no_charge"));
});

test("a worse mode applies at once", () => {
  assert.deepEqual(applyHysteresis("RED", state("GREEN"), NOW), { mode: "RED", pending: null });
  assert.deepEqual(applyHysteresis("ZERO", state("YELLOW", { pending: { mode: "GREEN", since: NOW - HOUR_MS } }), NOW), { mode: "ZERO", pending: null });
  // No state yet: the balance alone decides.
  assert.deepEqual(applyHysteresis("GREEN", undefined, NOW), { mode: "GREEN", pending: null });
});

test("a better mode waits 72 hours, and a dip restarts nothing it shouldn't", () => {
  let s = state("RED");
  const step = (raw: Mode, at: number) => {
    const r = applyHysteresis(raw, s, at);
    s = { ...s, mode: r.mode, pending: r.pending, at };
    return r;
  };
  assert.deepEqual(step("GREEN", NOW), { mode: "RED", pending: { mode: "GREEN", since: NOW } });
  assert.equal(step("GREEN", NOW + 71 * HOUR_MS).mode, "RED");
  // It held as YELLOW or better throughout, but not as GREEN: what applies is the worse of the two.
  assert.deepEqual(step("YELLOW", NOW + 71.5 * HOUR_MS), { mode: "RED", pending: { mode: "YELLOW", since: NOW } });
  assert.deepEqual(step("GREEN", NOW + 72 * HOUR_MS), { mode: "YELLOW", pending: { mode: "GREEN", since: NOW + 72 * HOUR_MS } });
  assert.equal(step("GREEN", NOW + 143 * HOUR_MS).mode, "YELLOW");
  assert.deepEqual(step("GREEN", NOW + 144 * HOUR_MS), { mode: "GREEN", pending: null });
});

test("falling back during the wait cancels it, and a clock that went backwards restarts it", () => {
  const waiting = state("RED", { pending: { mode: "YELLOW", since: NOW } });
  assert.deepEqual(applyHysteresis("RED", waiting, NOW + 10 * HOUR_MS), { mode: "RED", pending: null });
  assert.deepEqual(applyHysteresis("YELLOW", waiting, NOW - 5 * HOUR_MS), { mode: "RED", pending: { mode: "YELLOW", since: NOW - 5 * HOUR_MS } });
  // One donation doesn't flip the mode: a single run above the line changes nothing in force.
  const { budget } = computeBudget({ balanceMicro: usd("500"), obligations: OBLIGATIONS, now: NOW, prev: state("RED") });
  assert.equal(budget.rawMode, "GREEN");
  assert.equal(budget.mode, "RED");
  assert.equal(budget.pendingAppliesAt, NOW + 72 * HOUR_MS);
  assert.equal(budget.openrouter.monthlyMicro, 0n);
});

test("the design's 500 USDC example: surplus 461.10, target 92.22, 27.666 on day 1", () => {
  const h = hostingMonthly(OBLIGATIONS);
  const day1 = openrouterBudget(usd("500"), h, "GREEN", undefined, NOW);
  assert.equal(day1.budget.surplusMicro, usd("461.10"));
  assert.equal(day1.budget.rawMicro, usd("92.22"));
  assert.equal(day1.budget.targetMicro, usd("92.22"));
  assert.equal(day1.budget.monthlyMicro, usd("27.666"));
  assert.equal(day1.budget.dailyMicro, 922_200n);
  assert.equal(day1.budget.burstMicro, 1_844_400n);
  // A second run the same day doesn't rise again; the next day does.
  const s = state("GREEN", { openrouterMicro: day1.budget.monthlyMicro.toString(), openrouterDay: day1.day });
  assert.equal(openrouterBudget(usd("500"), h, "GREEN", s, NOW + HOUR_MS).budget.monthlyMicro, usd("27.666"));
  assert.equal(openrouterBudget(usd("500"), h, "GREEN", s, NOW + 24 * HOUR_MS).budget.monthlyMicro, usd("47.0322"));
  // About 90% of the target after 7 daily rises.
  let prev: BudgetState | undefined;
  let a = 0n;
  for (let d = 0; d < 7; d++) {
    const r = openrouterBudget(usd("500"), h, "GREEN", prev, NOW + d * 24 * HOUR_MS);
    a = r.budget.monthlyMicro;
    prev = state("GREEN", { openrouterMicro: a.toString(), openrouterDay: r.day });
  }
  assert.ok(a * 100n >= usd("92.22") * 90n && a < usd("92.22"));
});

test("OpenRouter: capped by mode, cut the same day, and 0 without a surplus", () => {
  const h = hostingMonthly(OBLIGATIONS);
  const at = (balance: string, mode: Mode, before = "0") => openrouterBudget(usd(balance), h, mode, state(mode, { openrouterMicro: usd(before).toString(), openrouterDay: isoDay(NOW) }), NOW).budget;
  // Caps: 150 in GREEN, 25 in YELLOW, 0 otherwise.
  assert.equal(at("5000", "GREEN").targetMicro, usd("150"));
  assert.equal(at("5000", "YELLOW").targetMicro, usd("25"));
  assert.equal(at("5000", "RED").targetMicro, 0n);
  assert.equal(at("5000", "ZERO").targetMicro, 0n);
  // Cuts are immediate, even on a day it already rose.
  assert.equal(at("100", "YELLOW", "80").monthlyMicro, usd("12.22"));
  assert.equal(at("21", "RED", "80").monthlyMicro, 0n);
  // No surplus above one month of hosting: nothing.
  assert.equal(at("38.90", "YELLOW").surplusMicro, 0n);
  assert.equal(at("38.90", "YELLOW", "10").monthlyMicro, 0n);
  // Queued spends come out of the surplus.
  assert.equal(openrouterBudget(usd("138.90"), h, "GREEN", undefined, NOW, usd("50")).budget.rawMicro, usd("10"));
});

test("a saved state is read strictly", () => {
  const s = state("RED", { pending: { mode: "YELLOW", since: NOW }, openrouterMicro: "27666000", openrouterDay: "2026-12-13" });
  assert.deepEqual(parseBudgetState(JSON.parse(JSON.stringify(s))), s);
  for (const bad of [null, {}, { ...s, mode: "BLUE" }, { ...s, openrouterMicro: 5 }, { ...s, openrouterMicro: "1.5" }, { ...s, pending: { mode: "GREEN" } }, { ...s, at: "now" }, { ...s, v: 2 }]) assert.throws(() => parseBudgetState(bad), /isn't one this engine wrote/);
  assert.throws(() => computeBudget({ balanceMicro: -1n, obligations: OBLIGATIONS, now: NOW }), /below zero/);
});
