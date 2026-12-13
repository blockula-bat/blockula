#!/usr/bin/env node
/**
 * The autonomy CLI, Phase 0.
 *
 *   shadow [--out DIR] [--state DIR] [--config FILE]   one shadow run
 *   mark-posted <draft id> [--out DIR] [--state DIR]   record the closer of a draft posted by hand
 *   verify-log [--out DIR] [--state DIR]               check the audit log's hash chain
 *
 * It exits non-zero only on an internal error. An endpoint that doesn't answer, a balance that
 * couldn't be read or a draft that fails are results, and are in the report.
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyLog } from "./audit.js";
import { httpRpc, type BaseRpc } from "./base.js";
import { loadObligations } from "./budget.js";
import { httpNode } from "./facts.js";
import { readJson } from "./files.js";
import { markPosted, parseAutonomyConfig, runShadow, statePaths } from "./shadow.js";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(PACKAGE, "..", "..");
/** Where the command was typed: npm runs a workspace script from the package's folder. */
const CWD = process.env.INIT_CWD ?? process.cwd();

function flags(args: string[]): { rest: string[]; flag: (name: string) => string | undefined } {
  const values = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const v = args[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${args[i]} needs a value`);
      values.set(args[i].slice(2), v);
      i++;
    } else rest.push(args[i]);
  }
  return { rest, flag: (name) => values.get(name) };
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const { rest, flag } = flags(args);
  const outDir = resolve(CWD, flag("out") ?? "autonomy-out");
  const stateDir = resolve(CWD, flag("state") ?? join(outDir, "state"));

  if (command === "shadow") {
    const configPath = resolve(CWD, flag("config") ?? join(PACKAGE, "config", "autonomy.json"));
    const raw = readJson(configPath);
    if (raw === undefined) throw new Error(`the config file (${configPath}) is missing`);
    const config = parseAutonomyConfig(raw);
    const rpcs = config.base.rpcs.map((u) => httpRpc(u));
    const report = await runShadow({
      now: Date.now(),
      config,
      obligations: loadObligations(join(PACKAGE, "config", "obligations.json")),
      baseRpcs: rpcs.length === 2 ? (rpcs as [BaseRpc, BaseRpc]) : null,
      nodes: config.nodes.map((u) => httpNode(u)),
      repoRoot: REPO,
      outDir,
      stateDir,
      xGuardConfigPath: join(PACKAGE, "config", "x-guard.json"),
    });
    const b = report.budget;
    console.log(b === null ? `balance not read: ${report.balanceError}` : `balance ${b.balanceUsd} USDC, cover ${b.coverMonths} months, mode ${b.mode}, OpenRouter ${b.openrouter.monthlyUsd} USD a month, paid 0`);
    console.log(`drafts: ${report.draftsPassing} passing, ${report.draftsFailing} failing; X guard: every call refused (${report.xGuard.decisions[0]?.reason ?? "unknown"})`);
    console.log(`report: ${join(outDir, "report.md")}`);
    return;
  }
  if (command === "mark-posted") {
    if (rest.length !== 1) throw new Error("usage: mark-posted <draft id>");
    console.log(`recorded the closer: ${markPosted(outDir, stateDir, rest[0])}`);
    return;
  }
  if (command === "verify-log") {
    const r = verifyLog(statePaths(stateDir).audit);
    console.log(`${r.entries} entries, head ${r.head}: the chain holds`);
    return;
  }
  throw new Error("usage: shadow | mark-posted <draft id> | verify-log   [--out DIR] [--state DIR] [--config FILE]");
}

main().catch((e: unknown) => {
  console.error(`error: ${(e as Error).message}`);
  process.exit(1);
});
