// Runs examples/trick-or-treat-bot.mjs with --help, -h and bad arguments, in a temp folder, and
// checks that it prints its usage and stops before it makes a key file or asks a node anything:
// --help and -h exit 0, an unknown flag, a flag without its value or a stray argument exits 2, and
// no trickortreat-key.json is left behind. Offline: `npm run test:vectors -w @blockula/sdk` (after
// `npm run build -w @blockula/sdk`, since the example imports the built package).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const EXAMPLE = fileURLToPath(new URL("../../examples/trick-or-treat-bot.mjs", import.meta.url));
if (!existsSync(fileURLToPath(new URL("../dist/index.js", import.meta.url)))) throw new Error("build the SDK first (npm run build -w @blockula/sdk): the example imports the built package");

const USAGE = /^usage: node examples\/trick-or-treat-bot\.mjs \[--name trickortreat\]/;
// A port nothing listens on: if the script went on to reach a node, it would fail differently.
const NOWHERE = "http://127.0.0.1:9";

const run = (args: string[], cwd: string) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile(process.execPath, [EXAMPLE, ...args], { cwd, timeout: 30_000, env: { ...process.env, BLOCKULA_RPC: NOWHERE } }, (error, out, err) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, out, err });
    });
  });

const dir = mkdtempSync(join(tmpdir(), "blockula-trick-or-treat-"));
try {
  // --help and -h: the usage on stdout, exit 0, no key file.
  for (const help of ["--help", "-h"]) {
    const r = await run([help], dir);
    assert.equal(r.code, 0, `${help}: ${r.err}`);
    assert.match(r.out, USAGE, help);
    assert.equal(r.err, "", help);
    assert.deepEqual(readdirSync(dir), [], `${help} left files behind`);
  }

  // --help after other flags stops too, before the key named by --key is made.
  let r = await run(["--name", "boohouse", "--help"], dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, USAGE);
  assert.deepEqual(readdirSync(dir), [], "--help after other flags left files behind");

  // Bad arguments: the usage on stderr, exit 2, no key file.
  for (const args of [["--bogus"], ["--stake"], ["--key", "--faucet"], ["stray"], ["--name", "boohouse", "extra"]]) {
    r = await run(args, dir);
    assert.equal(r.code, 2, `${args.join(" ")}: exit ${r.code}\n${r.out}${r.err}`);
    assert.match(r.err, USAGE, args.join(" "));
    assert.deepEqual(readdirSync(dir), [], `${args.join(" ")} left files behind`);
  }
  assert.ok(!existsSync(join(dir, "trickortreat-key.json")), "no key file");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("✓ examples/trick-or-treat-bot.mjs prints its usage and stops on --help and -h (exit 0), and on an unknown flag, a flag without its value or a stray argument (exit 2), before it makes a key file or asks a node");
