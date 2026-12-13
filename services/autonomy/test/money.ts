// Money is whole micro units: parsing, printing and ratios, with no floats.
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatUsd, parseUsd, ratio2 } from "../src/money.js";

test("USD text becomes micro units and back", () => {
  assert.equal(parseUsd("14.40"), 14_400_000n);
  assert.equal(parseUsd("5"), 5_000_000n);
  assert.equal(parseUsd("0.000001"), 1n);
  assert.equal(formatUsd(14_400_000n), "14.40");
  assert.equal(formatUsd(0n), "0.00");
  assert.equal(formatUsd(27_666_000n), "27.666");
  assert.equal(formatUsd(1n), "0.000001");
  assert.equal(formatUsd(-500_000n), "-0.50");
});

test("anything that isn't amount text is refused, numbers included", () => {
  for (const bad of [5, 5.5, "5.", ".5", "-1", "1e3", "1.0000001", "", null, undefined, "five"]) assert.throws(() => parseUsd(bad), /isn't an amount/);
});

test("a ratio is rounded down to two decimals", () => {
  assert.equal(ratio2(21_000_000n, 38_900_000n), "0.53");
  assert.equal(ratio2(500_000_000n, 38_900_000n), "12.85");
  assert.equal(ratio2(0n, 1n), "0.00");
  assert.throws(() => ratio2(1n, 0n), /above zero/);
});
