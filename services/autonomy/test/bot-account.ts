// The bot's Hunt account script, offline: the dry run makes nothing, a write makes one private
// file and gives back only the address, and nothing here reaches a node.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_KEY_FILE, createBotAccount, describePlan, expandHome, parseBotAccountConfig, sdkGenerate, type Generate } from "../src/bot-account.js";
import { tempDir } from "./fake.js";

const CONFIG = JSON.parse(readFileSync(new URL("../config/bot-account.json", import.meta.url), "utf8")) as Record<string, unknown>;
const SEED = "5e".repeat(32);
const ADDRESS = "boo1a932kj6qu4uvn5zq9l4498mprn6vqzsduaukytu66atk4vqufmus6pwfum";
const fixed: Generate = async () => ({ seedHex: SEED, address: ADDRESS });

test("the checked-in config holds the proposed caps", () => {
  const c = parseBotAccountConfig(CONFIG);
  assert.equal(c.keyFile, DEFAULT_KEY_FILE);
  assert.equal(c.keyFile, "~/.blockula-autonomy/bot-hunt-account.json");
  assert.deepEqual(c.caps, { maxBalanceFang: "20000", maxFangPerHunt: "1000", maxOpenHunts: 5, maxAwardedFangPer30Days: "5000", awardOnlyOnPrsMergedByAHumanMaintainer: true });
});

test("a config that loosens the human-merge rule, or isn't whole FANG as text, is refused", () => {
  const caps = CONFIG.caps as Record<string, unknown>;
  assert.throws(() => parseBotAccountConfig({ ...CONFIG, caps: { ...caps, awardOnlyOnPrsMergedByAHumanMaintainer: false } }), /can't be switched off/);
  assert.throws(() => parseBotAccountConfig({ ...CONFIG, caps: { ...caps, maxBalanceFang: 20000 } }), /whole FANG as text/);
  assert.throws(() => parseBotAccountConfig({ ...CONFIG, caps: { ...caps, maxFangPerHunt: "30000" } }), /can't be larger/);
  assert.throws(() => parseBotAccountConfig(undefined), /bot account config/);
});

test("the dry run says what would happen and makes nothing", () => {
  const { dir, done } = tempDir("autonomy-bot-");
  try {
    const path = join(dir, "keys", "bot-hunt-account.json");
    const text = describePlan(path, parseBotAccountConfig(CONFIG).caps).join("\n");
    assert.match(text, /^DRY RUN: nothing was generated and nothing was written\./);
    for (const part of ["ML-DSA-65", "Wallet.generate()", "bech32m(\"boo\", BLAKE3(public key))", path, "mode 0600", "mode 0700", "never the seed or the key", "20000 FANG", "1000 FANG a Hunt", "5 open Hunts", "5000 FANG awarded per 30 days", "human maintainer merged", "FANG has no value", "would not register a name, ask the faucet, fund the account or submit any transaction"]) assert.ok(text.includes(part), part);
    // It names no key, and it made neither the folder nor the file.
    assert.ok(!/boo1[a-z0-9]{20,}/.test(text) && !/[0-9a-f]{64}/.test(text));
    assert.deepEqual(readdirSync(dir), []);
    writeFileSync(path.replace("/keys/", "/"), "x");
    assert.match(describePlan(path.replace("/keys/", "/"), parseBotAccountConfig(CONFIG).caps).join("\n"), /THAT FILE EXISTS/);
  } finally {
    done();
  }
});

test("a write makes one 0600 file in a 0700 folder and returns only the address", async () => {
  const { dir, done } = tempDir("autonomy-bot-");
  try {
    const path = join(dir, "keys", "bot-hunt-account.json");
    const out = await createBotAccount(path, fixed);
    assert.equal(out, ADDRESS);
    assert.ok(!out.includes(SEED));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "keys")).mode & 0o777, 0o700);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { v: 1, seed: SEED });
    assert.deepEqual(readdirSync(join(dir, "keys")), ["bot-hunt-account.json"]);
  } finally {
    done();
  }
});

test("a write never replaces a file, and the error doesn't show what the file holds", async () => {
  const { dir, done } = tempDir("autonomy-bot-");
  try {
    const path = join(dir, "bot-hunt-account.json");
    await createBotAccount(path, fixed);
    const before = readFileSync(path, "utf8");
    let asked = 0;
    await assert.rejects(createBotAccount(path, async () => (asked++, { seedHex: "11".repeat(32), address: ADDRESS })), (e: Error) => /never replaced/.test(e.message) && !e.message.includes(SEED));
    // No key was even generated for the refused write.
    assert.equal(asked, 0);
    assert.equal(readFileSync(path, "utf8"), before);
  } finally {
    done();
  }
});

test("a generator that returns something else writes nothing", async () => {
  const { dir, done } = tempDir("autonomy-bot-");
  try {
    const path = join(dir, "bot-hunt-account.json");
    await assert.rejects(createBotAccount(path, async () => ({ seedHex: "short", address: ADDRESS })), /didn't return a seed and a boo1 address/);
    await assert.rejects(createBotAccount(path, async () => ({ seedHex: SEED, address: "0x1111111111111111111111111111111111111111" })), /didn't return/);
    assert.ok(!existsSync(path));
  } finally {
    done();
  }
});

test("the SDK derives a boo1 address from a new ML-DSA key, in memory and offline", async () => {
  const realFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (async () => (requests++, Promise.reject(new Error("no network in this test")))) as typeof fetch;
  try {
    const [a, b] = [await sdkGenerate(), await sdkGenerate()];
    for (const k of [a, b]) {
      assert.match(k.address, /^boo1[02-9ac-hj-np-z]{50,}$/);
      assert.match(k.seedHex, /^[0-9a-f]{64}$/);
    }
    assert.notEqual(a.address, b.address);
    // The address is the seed's: the SDK gives the same one back for it.
    const { Wallet, addressFromPublicKey } = await import("@blockula/sdk");
    assert.equal(addressFromPublicKey(Wallet.fromSeed(a.seedHex).publicKey, "boo"), a.address);
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("~ is the home folder", () => {
  assert.equal(expandHome("~/.blockula-autonomy/bot-hunt-account.json", "/home/bot"), "/home/bot/.blockula-autonomy/bot-hunt-account.json");
  assert.equal(expandHome("/abs/key.json", "/home/bot"), "/abs/key.json");
});
