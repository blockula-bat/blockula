#!/usr/bin/env node
/**
 * The bot's Hunt account key.
 *
 *   bot-account            a dry run: says what --write would do, and makes nothing
 *   bot-account --write    makes the key, offline, and prints the account's address only
 *
 * `--write` generates an ML-DSA-65 key with `@blockula/sdk` (`Wallet.generate`: 32 random bytes
 * are the seed, and the address is bech32m("boo", BLAKE3(public key))), writes the seed to a new
 * file of mode 0600 in a folder of mode 0700, and refuses to replace a file that is there. It
 * prints the `boo1…` address and never the seed or the key.
 *
 * It contacts no node: nothing is registered, funded or submitted. FANG has no value.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord, readJson } from "./files.js";

export const DEFAULT_KEY_FILE = "~/.blockula-autonomy/bot-hunt-account.json";

export interface BotAccountCaps {
  maxBalanceFang: string;
  maxFangPerHunt: string;
  maxOpenHunts: number;
  maxAwardedFangPer30Days: string;
  awardOnlyOnPrsMergedByAHumanMaintainer: true;
}

const FANG = /^\d{1,12}$/;

/** Reads `config/bot-account.json`. The caps are proposals: nothing enforces them in Phase 0. */
export function parseBotAccountConfig(raw: unknown): { keyFile: string; caps: BotAccountCaps } {
  if (!isRecord(raw) || raw.v !== 1 || !isRecord(raw.caps)) throw new Error("the bot account config must be {\"v\":1,\"caps\":{…}}");
  const c = raw.caps;
  for (const k of ["maxBalanceFang", "maxFangPerHunt", "maxAwardedFangPer30Days"] as const) if (typeof c[k] !== "string" || !FANG.test(c[k] as string)) throw new Error(`the bot account config needs caps.${k}, whole FANG as text`);
  if (typeof c.maxOpenHunts !== "number" || !Number.isInteger(c.maxOpenHunts) || c.maxOpenHunts < 0) throw new Error("the bot account config needs caps.maxOpenHunts");
  if (c.awardOnlyOnPrsMergedByAHumanMaintainer !== true) throw new Error("awards go only to pull requests a human maintainer merged: that cap can't be switched off");
  if (BigInt(c.maxFangPerHunt as string) > BigInt(c.maxBalanceFang as string)) throw new Error("one Hunt can't be larger than the account's cap");
  return {
    keyFile: typeof raw.keyFile === "string" ? raw.keyFile : DEFAULT_KEY_FILE,
    caps: { maxBalanceFang: c.maxBalanceFang as string, maxFangPerHunt: c.maxFangPerHunt as string, maxOpenHunts: c.maxOpenHunts, maxAwardedFangPer30Days: c.maxAwardedFangPer30Days as string, awardOnlyOnPrsMergedByAHumanMaintainer: true },
  };
}

export const expandHome = (path: string, home: string = homedir()): string => (path === "~" || path.startsWith("~/") ? join(home, path.slice(1)) : resolve(path));

/** A new key: its seed (hex, secret) and its address. */
export type Generate = () => Promise<{ seedHex: string; address: string }>;

/** A new ML-DSA-65 key from the SDK, made in memory. Nothing is written and no node is contacted. */
export const sdkGenerate: Generate = async () => {
  const { Wallet, addressFromPublicKey } = await import("@blockula/sdk");
  const wallet = Wallet.generate();
  return { seedHex: Buffer.from(wallet.seed).toString("hex"), address: addressFromPublicKey(wallet.publicKey, "boo") };
};

/** What the dry run prints. It names no key, because none exists. */
export function describePlan(path: string, caps: BotAccountCaps): string[] {
  return [
    "DRY RUN: nothing was generated and nothing was written.",
    "",
    "With --write this would:",
    "  1. generate an ML-DSA-65 key (FIPS 204, the signature scheme the chain uses), offline, with @blockula/sdk's Wallet.generate():",
    "     32 random bytes are the seed, and the key pair is derived from the seed",
    "  2. derive the account's address: bech32m(\"boo\", BLAKE3(public key)), a boo1… address",
    `  3. write {"v":1,"seed":"…"} to ${path} (mode 0600), creating ${dirname(path)} (mode 0700)`,
    existsSync(path) ? "     THAT FILE EXISTS: --write would refuse and change nothing" : "     it refuses to replace a file that is already there",
    "  4. print the boo1… address, and never the seed or the key",
    "",
    "It would not register a name, ask the faucet, fund the account or submit any transaction.",
    "",
    "Proposed caps for the account (config/bot-account.json; proposals, enforced by nothing yet):",
    `  balance at most ${caps.maxBalanceFang} FANG; at most ${caps.maxFangPerHunt} FANG a Hunt; at most ${caps.maxOpenHunts} open Hunts;`,
    `  at most ${caps.maxAwardedFangPer30Days} FANG awarded per 30 days; awards only on pull requests a human maintainer merged.`,
    "FANG has no value.",
  ];
}

/** Makes the key file. Returns the address: the only thing a caller may print. */
export async function createBotAccount(path: string, generate: Generate = sdkGenerate): Promise<string> {
  if (existsSync(path)) throw new Error(`${path} exists: a key file is never replaced`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const { seedHex, address } = await generate();
  if (!/^[0-9a-f]{64}$/.test(seedHex) || !/^boo1[02-9ac-hj-np-z]{20,}$/.test(address)) throw new Error("the key generator didn't return a seed and a boo1 address");
  // "wx": fails if the file appeared meanwhile, so it never overwrites.
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, JSON.stringify({ v: 1, seed: seedHex }) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return address;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== "--write");
  if (unknown.length > 0) throw new Error(`usage: bot-account [--write]   (unknown: ${unknown.join(" ")})`);
  const configPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "config", "bot-account.json");
  const config = parseBotAccountConfig(readJson(configPath));
  const path = expandHome(config.keyFile);
  if (!args.includes("--write")) {
    console.log(describePlan(path, config.caps).join("\n"));
    return;
  }
  console.log(await createBotAccount(path));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(`error: ${(e as Error).message}`);
    process.exit(1);
  });
}
