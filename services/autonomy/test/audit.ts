// The audit log, offline: the hash chain, what breaks it, and the refusal to append after damage.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AUDIT_GENESIS, AuditLog, canonical, entryHash, parseLog, verifyEntries, verifyLog } from "../src/audit.js";

function temp(): { path: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "autonomy-audit-"));
  return { path: join(dir, "audit.jsonl"), done: () => rmSync(dir, { recursive: true, force: true }) };
}

function filled(path: string): AuditLog {
  let t = 1_000;
  const log = new AuditLog(path, () => (t += 1_000));
  log.append("run_start", { phase: 0 });
  log.append("balance", { micro_usdc: "21000000", block: 12, endpoints: ["a", "b"] });
  log.append("draft", { id: "validators", passes: true, lint: [] });
  return log;
}

test("canonical JSON sorts keys and refuses fractions", () => {
  assert.equal(canonical({ b: 1, a: "x", c: [{ z: null, y: true }] }), '{"a":"x","b":1,"c":[{"y":true,"z":null}]}');
  assert.equal(canonical({ a: 1, b: 2 }), canonical({ b: 2, a: 1 }));
  assert.throws(() => canonical({ a: 1.5 }), /whole number/);
});

test("each entry holds the hash of the one before", () => {
  const { path, done } = temp();
  try {
    const log = filled(path);
    const entries = parseLog(readFileSync(path, "utf8"));
    assert.deepEqual(entries.map((e) => e.seq), [1, 2, 3]);
    assert.equal(entries[0].prev, AUDIT_GENESIS);
    for (let i = 1; i < entries.length; i++) assert.equal(entries[i].prev, entries[i - 1].hash);
    const e = entries[1];
    assert.equal(e.hash, createHash("sha256").update(`${e.prev}\n${e.seq}\n${e.at}\n${e.type}\n${e.data}`).digest("hex"));
    assert.equal(e.hash, entryHash(e.prev, e.seq, e.at, e.type, e.data));
    assert.equal(verifyEntries(entries), entries[2].hash);
    assert.deepEqual(verifyLog(path), { entries: 3, head: log.headHash });
  } finally {
    done();
  }
});

test("a log reopened goes on from its head", () => {
  const { path, done } = temp();
  try {
    const head = filled(path).headHash;
    const again = new AuditLog(path, () => 9_000);
    assert.equal(again.length, 3);
    const e = again.append("run_end", { paid: "0" });
    assert.equal(e.seq, 4);
    assert.equal(e.prev, head);
    assert.equal(verifyLog(path).entries, 4);
  } finally {
    done();
  }
});

test("tampering is detected: changed data, a removed entry, a reordered one, a cut line", () => {
  const { path, done } = temp();
  try {
    filled(path);
    const original = readFileSync(path, "utf8");
    const lines = original.trimEnd().split("\n");

    writeFileSync(path, original.replace("21000000", "99000000"));
    assert.throws(() => verifyLog(path), /entry 2's hash doesn't match its contents/);
    // A broken log is never appended to.
    assert.throws(() => new AuditLog(path), /entry 2/);

    writeFileSync(path, [lines[0], lines[2]].join("\n") + "\n");
    assert.throws(() => verifyLog(path), /gap/);

    writeFileSync(path, [lines[1], lines[0], lines[2]].join("\n") + "\n");
    assert.throws(() => verifyLog(path), /gap|hash/);

    // An entry rewritten with its own hash recomputed still breaks the next one's `prev`.
    const e = JSON.parse(lines[1]) as { seq: number; at: number; type: string; data: string; prev: string; hash: string };
    e.data = e.data.replace("21000000", "99000000");
    e.hash = entryHash(e.prev, e.seq, e.at, e.type, e.data);
    writeFileSync(path, [lines[0], JSON.stringify(e), lines[2]].join("\n") + "\n");
    assert.throws(() => verifyLog(path), /entry 3 doesn't hold the hash of entry 2/);

    writeFileSync(path, original.slice(0, -20));
    assert.throws(() => verifyLog(path), /cut short|isn't JSON/);

    writeFileSync(path, original);
    assert.equal(verifyLog(path).entries, 3);
  } finally {
    done();
  }
});

test("a missing log is empty, and a bad type is refused", () => {
  const { path, done } = temp();
  try {
    assert.deepEqual(verifyLog(path), { entries: 0, head: AUDIT_GENESIS });
    assert.throws(() => new AuditLog(path).append("Bad Type", {}), /isn't an entry type/);
  } finally {
    done();
  }
});
