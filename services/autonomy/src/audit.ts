/**
 * The audit log: an append-only JSONL file, one entry a line, each holding the hash of the one
 * before, so a copy can't be rewritten without every later hash changing. The hash is the one
 * `services/donations/src/ledger.ts` uses:
 *
 *   hash = SHA-256( prev ‖ "\n" ‖ seq ‖ "\n" ‖ at ‖ "\n" ‖ type ‖ "\n" ‖ data )
 *
 * `prev` is the previous entry's hash (64 zeros for the first), `seq` counts from 1, `at` is
 * milliseconds since 1970, and `data` is the entry's JSON with keys sorted and no spaces
 * (`canonical`). Every value in `data` is text, a whole number, a boolean, `null`, or a list or
 * object of those: amounts are decimal strings.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export const AUDIT_GENESIS = "0".repeat(64);

export interface AuditEntry {
  seq: number;
  at: number;
  type: string;
  /** Canonical JSON. */
  data: string;
  prev: string;
  hash: string;
}

export type AuditData = { readonly [key: string]: AuditValue };
export type AuditValue = string | number | boolean | null | readonly AuditValue[] | AuditData;

/** JSON with every object's keys sorted and no spaces: one text per value. */
export function canonical(v: AuditValue): string {
  if (v === null || typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("an audit number is a whole number: write amounts as text");
    return String(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (typeof v === "object") {
    const o = v as AuditData;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  throw new Error("an audit value is text, a whole number, a boolean, null, a list or an object");
}

/** The hash of an entry with these fields. */
export function entryHash(prev: string, seq: number, at: number, type: string, data: string): string {
  return createHash("sha256").update(`${prev}\n${seq}\n${at}\n${type}\n${data}`).digest("hex");
}

/**
 * Checks a whole log: sequence numbers without gaps, each `prev` the hash before it, each hash
 * recomputed. Returns the head hash, or throws at the first entry that doesn't fit.
 */
export function verifyEntries(entries: readonly AuditEntry[]): string {
  let seq = 0;
  let hash = AUDIT_GENESIS;
  for (const e of entries) {
    if (e.seq !== seq + 1) throw new Error(`entry ${e.seq} follows entry ${seq}: the log has a gap`);
    if (e.prev !== hash) throw new Error(`entry ${e.seq} doesn't hold the hash of entry ${seq}`);
    if (entryHash(e.prev, e.seq, e.at, e.type, e.data) !== e.hash) throw new Error(`entry ${e.seq}'s hash doesn't match its contents`);
    ({ seq, hash } = e);
  }
  return hash;
}

/** The entries of a log file's text. Throws on a line that isn't an entry. */
export function parseLog(text: string): AuditEntry[] {
  const out: AuditEntry[] = [];
  const lines = text.split("\n");
  if (lines.pop() !== "") throw new Error("the log doesn't end with a newline: its last entry was cut short");
  lines.forEach((line, i) => {
    let e: Partial<AuditEntry>;
    try {
      e = JSON.parse(line) as Partial<AuditEntry>;
    } catch {
      throw new Error(`line ${i + 1} of the log isn't JSON`);
    }
    if (e === null || typeof e !== "object" || typeof e.seq !== "number" || typeof e.at !== "number" || typeof e.type !== "string" || typeof e.data !== "string" || typeof e.prev !== "string" || typeof e.hash !== "string") {
      throw new Error(`line ${i + 1} of the log isn't an entry`);
    }
    out.push({ seq: e.seq, at: e.at, type: e.type, data: e.data, prev: e.prev, hash: e.hash });
  });
  return out;
}

/** Reads and checks a log file. A file that doesn't exist is an empty log. */
export function verifyLog(path: string): { entries: number; head: string } {
  const entries = existsSync(path) ? parseLog(readFileSync(path, "utf8")) : [];
  return { entries: entries.length, head: verifyEntries(entries) };
}

/**
 * An audit log open for appending. Opening checks the whole file and refuses a broken one, so
 * nothing is ever appended after a tampered entry.
 */
export class AuditLog {
  private seq: number;
  private head: string;

  constructor(
    readonly path: string,
    private readonly now: () => number = Date.now,
  ) {
    const entries = existsSync(path) ? parseLog(readFileSync(path, "utf8")) : [];
    this.head = verifyEntries(entries);
    this.seq = entries.length;
    mkdirSync(dirname(path), { recursive: true });
  }

  append(type: string, data: AuditData): AuditEntry {
    if (!/^[a-z][a-z0-9_]*$/.test(type)) throw new Error(`${JSON.stringify(type)} isn't an entry type`);
    const text = canonical(data);
    const at = this.now();
    const seq = this.seq + 1;
    const entry: AuditEntry = { seq, at, type, data: text, prev: this.head, hash: entryHash(this.head, seq, at, type, text) };
    appendFileSync(this.path, JSON.stringify(entry) + "\n", { mode: 0o600 });
    this.seq = seq;
    this.head = entry.hash;
    return entry;
  }

  get headHash(): string {
    return this.head;
  }

  get length(): number {
    return this.seq;
  }
}
