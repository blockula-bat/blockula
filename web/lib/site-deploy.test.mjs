// scripts/deploy-site-porkbun.mjs: which files go up, in which requests, what's stale on the host,
// and the calls it makes, against a fake API. Nothing here talks to Porkbun. Run with
// `npm test -w @blockula/web`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { ALLOWED, API, MAX_REQUEST_BYTES, entryBytes, localFiles, planDeploy, planText, porkbun, refusal, stale } from "../../scripts/deploy-site-porkbun.mjs";

const f = (path, size = 10) => ({ path, size });

test("files Porkbun doesn't take are skipped, each with why", () => {
  for (const path of ["index.html", "terms/index.html", "_next/static/chunks/a.js", "a.css", "x/index.txt", "__next._tree.txt", "icon.svg", "share/blockula.png", "_next/static/media/f.woff2", "manifest.webmanifest", "A.PNG"]) assert.equal(refusal(f(path)), null, path);
  assert.match(refusal(f("_headers")), /no file extension/);
  assert.match(refusal(f("_next/static/LICENSE")), /no file extension/);
  assert.match(refusal(f("a.php")), /doesn't take \.php/);
  assert.match(refusal(f("out-site.Caddyfile")), /doesn't take \.caddyfile/);
  assert.match(refusal(f("a%20b.html")), /character/);
  assert.match(refusal(f("../a.html")), /character/);
  assert.match(refusal(f("big.png", MAX_REQUEST_BYTES)), /too large/);
  assert.ok(ALLOWED.has("html") && ALLOWED.has("woff2") && !ALLOWED.has("php"));

  const plan = planDeploy([f("index.html"), f("_headers"), f("a.js"), f("a.exe")]);
  assert.deepEqual(plan.upload.map((x) => x.path), ["a.js", "index.html"]);
  assert.deepEqual(plan.skipped.map((x) => x.path), ["_headers", "a.exe"]);
});

test("a request never passes the limit, every file goes up once, and pages go last", () => {
  const body = (batch) => Buffer.byteLength(JSON.stringify({ apikey: "pk1_" + "k".repeat(64), secretapikey: "sk1_" + "s".repeat(64), files: batch.map((x) => ({ path: x.path, content: Buffer.alloc(x.size).toString("base64") })) }));
  const files = [f("index.html", 40_000), f("terms/index.html", 30_000), ...Array.from({ length: 40 }, (_, i) => f(`_next/static/chunks/${String(i).padStart(2, "0")}.js`, 100_000 + i * 7919)), f("_next/static/media/big.woff2", 700_000), f("icon.svg", 1)];
  const max = 1_000_000;
  const plan = planDeploy(files, max);
  assert.ok(plan.batches.length > 4, `${plan.batches.length} requests`);
  for (const b of plan.batches) {
    assert.ok(b.length > 0);
    assert.ok(body(b) <= max + 200, `${body(b)} bytes`);
    assert.ok(b.reduce((n, x) => n + entryBytes(x), 0) <= max);
  }
  assert.deepEqual(plan.batches.flat().map((x) => x.path).sort(), files.map((x) => x.path).sort());
  const order = plan.upload.map((x) => x.path);
  assert.deepEqual(order.slice(-2), ["terms/index.html", "index.html"], "assets first, the front page last");
  // What a file adds to the body is what it's counted as.
  assert.equal(entryBytes(f("a.js", 5)), Buffer.byteLength(JSON.stringify({ path: "a.js", content: Buffer.alloc(5).toString("base64") })) + 1);

  assert.deepEqual(planDeploy([]).batches, []);
  assert.equal(planDeploy([f("a.js", 1), f("b.js", 2)]).batches.length, 1);
  // The real limit: under Porkbun's 10 MB with room to spare.
  assert.ok(MAX_REQUEST_BYTES < 10 * 1000 * 1000 - 100_000);
  const real = planDeploy(Array.from({ length: 30 }, (_, i) => f(`${i}.wasm`, 1_000_000)));
  assert.equal(real.batches.length, 5);
  for (const b of real.batches) assert.ok(body(b) < 10 * 1000 * 1000);
});

test("the plan reads as a list of requests and what was left out", () => {
  const text = planText(planDeploy([f("index.html", 2048), f("a.js", 1024), f("_headers")]), "blockula.app");
  assert.match(text, /^blockula\.app: 2 files, 3\.0 KiB, in 1 request\n  request 1: 2 files, .* as sent\n    \+ a\.js \(1\.0 KiB\)\n    \+ index\.html \(2\.0 KiB\)\n  ! _headers: not uploaded: it has no file extension/);
});

test("stale is what the host holds and the export doesn't, a whole directory at a time", () => {
  const local = ["index.html", "terms/index.html", "_next/static/chunks/new.js", "_next/static/abc/_buildManifest.js"];
  assert.deepEqual(stale([...local], local), []);
  assert.deepEqual(
    stale(["index.html", "old.html", "send/index.html", "send/x/index.txt", "_next/static/chunks/old.js", "_next/static/chunks/new.js", "_next/static/old/_buildManifest.js", "_next/static/old/_ssgManifest.js", ".well-known/apm.json", ".well-known/acme-challenge/t.txt"], local),
    ["_next/static/chunks/old.js", "_next/static/old/", "old.html", "send/"],
  );
});

/** A fake of Porkbun's hosting API: `tree` is path → true, and every call is recorded. */
function fake(tree = {}, answers = []) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, headers: init.headers, method: init.method });
    const scripted = answers.shift();
    if (scripted) return scripted;
    const ok = (json) => ({ ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ status: "SUCCESS", ...json }) });
    if (url.includes("/hosting/deploy/")) {
      for (const file of body.files) tree[file.path] = Buffer.from(file.content, "base64").toString();
      return ok({ deployed: body.files.map((x) => x.path), skipped: [] });
    }
    if (url.includes("/hosting/files/")) {
      const dir = body.path ? `${body.path}/` : "";
      return ok({ path: body.path, files: [...new Set(Object.keys(tree).filter((p) => p.startsWith(dir)).map((p) => p.slice(dir.length).split("/")[0]))] });
    }
    if (url.includes("/hosting/deleteFile/")) {
      for (const p of Object.keys(tree)) if (p === body.path || (body.recursive && p.startsWith(`${body.path}/`))) delete tree[p];
      return ok({ deleted: body.path });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { calls, fetch, tree };
}
const keys = { apikey: "pk1_secret-a", secretapikey: "sk1_secret-b" };

test("deploy posts each batch as base64 to the domain's endpoint, with the keys in the body only", async () => {
  const api = fake();
  const host = porkbun({ domain: "blockula.app", ...keys, fetch: api.fetch });
  const content = { "a.js": Buffer.from([0, 255, 1, 254]), "index.html": Buffer.from("<h1>é</h1>") };
  const r = await host.deploy([f("a.js"), f("index.html")], (path) => content[path]);
  assert.deepEqual(r, { deployed: ["a.js", "index.html"], skipped: [] });
  assert.equal(api.calls.length, 1);
  const [call] = api.calls;
  assert.equal(call.url, `${API}/hosting/deploy/blockula.app`);
  assert.equal(call.url, "https://api.porkbun.com/api/json/v3/hosting/deploy/blockula.app");
  assert.equal(call.method, "POST");
  assert.deepEqual(call.body, { ...keys, files: [{ path: "a.js", content: "AP8B/g==" }, { path: "index.html", content: content["index.html"].toString("base64") }] });
  assert.ok(!JSON.stringify(call.headers).includes("secret"), "not in a header or the URL");
  assert.equal(api.tree["index.html"], "<h1>é</h1>");
});

test("the host's files are read a directory at a time, and stale ones deleted", async () => {
  const api = fake({ "index.html": 1, "old.html": 1, "_next/static/chunks/old.js": 1, "_next/static/chunks/new.js": 1, "send/index.html": 1, "send/_/index.txt": 1, ".well-known/apm.json": 1 });
  const host = porkbun({ domain: "example.com", ...keys, fetch: api.fetch });
  const remote = await host.files();
  assert.deepEqual(remote, [".well-known/apm.json", "_next/static/chunks/new.js", "_next/static/chunks/old.js", "index.html", "old.html", "send/_/index.txt", "send/index.html"]);
  assert.ok(api.calls.every((c) => c.url === `${API}/hosting/files/example.com`));
  assert.deepEqual(api.calls.map((c) => c.body.path).sort(), ["", ".well-known", "_next", "_next/static", "_next/static/chunks", "send", "send/_"]);

  const old = stale(remote, ["index.html", "_next/static/chunks/new.js"]);
  assert.deepEqual(old, ["_next/static/chunks/old.js", "old.html", "send/"]);
  api.calls.length = 0;
  for (const path of old) await host.remove(path);
  assert.deepEqual(api.calls.map((c) => [c.url.replace(API, ""), c.body.path, c.body.recursive]), [
    ["/hosting/deleteFile/example.com", "_next/static/chunks/old.js", undefined],
    ["/hosting/deleteFile/example.com", "old.html", undefined],
    ["/hosting/deleteFile/example.com", "send", true],
  ]);
  assert.deepEqual(Object.keys(api.tree).sort(), [".well-known/apm.json", "_next/static/chunks/new.js", "index.html"]);
});

test("an error from Porkbun is reported without the keys; a busy answer is tried again", async () => {
  const res = (status, body, headers = {}) => ({ ok: status < 400, status, headers: new Headers(headers), text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  const refused = fake({}, [res(400, { status: "ERROR", message: `Invalid API key. (${keys.apikey} / ${keys.secretapikey})` })]);
  await assert.rejects(porkbun({ domain: "blockula.app", ...keys, fetch: refused.fetch }).deploy([f("a.js")], () => Buffer.from("x")), (e) => {
    assert.match(e.message, /Porkbun answered 400 to \/hosting\/deploy: .*Invalid API key\. \(\*\*\* \/ \*\*\*\)/);
    assert.ok(!e.message.includes("secret"));
    return true;
  });
  // 200 with a status that isn't SUCCESS is an error too.
  await assert.rejects(porkbun({ domain: "blockula.app", ...keys, fetch: fake({}, [res(200, { status: "ERROR", message: "Hosting must be ACTIVE" })]).fetch }).files(), /Hosting must be ACTIVE/);
  await assert.rejects(porkbun({ domain: "blockula.app", ...keys, fetch: fake({}, [res(200, "<html>not json</html>")]).fetch }).files(), /not json/);
  await assert.rejects(porkbun({ domain: "blockula.app", ...keys, fetch: async () => { throw new Error(`connect failed for ${keys.secretapikey}`); } }).files(), (e) => /didn't answer/.test(e.message) && !e.message.includes("secret"));

  const waits = [];
  const busy = fake({}, [res(429, { status: "ERROR", code: "RATE_LIMIT_EXCEEDED" }, { "retry-after": "3" }), res(503, "busy")]);
  const r = await porkbun({ domain: "blockula.app", ...keys, fetch: busy.fetch, wait: async (ms) => waits.push(ms) }).deploy([f("a.js")], () => Buffer.from("x"));
  assert.deepEqual(r.deployed, ["a.js"]);
  assert.equal(busy.calls.length, 3);
  assert.deepEqual(waits, [3000, 4000]);
  // It gives up after four tries.
  const down = fake({}, Array.from({ length: 4 }, () => res(503, "down")));
  await assert.rejects(porkbun({ domain: "blockula.app", ...keys, fetch: down.fetch, wait: async () => {} }).files(), /answered 503/);
  assert.equal(down.calls.length, 4);
});

const script = fileURLToPath(new URL("../../scripts/deploy-site-porkbun.mjs", import.meta.url));
// Run with no keys in its environment: every case here stops before any request.
const run = (args, env = {}) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
function site(files) {
  const dir = mkdtempSync(join(tmpdir(), "site-deploy-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

test("the script is a dry run unless told --apply, and needs both keys to do more", () => {
  const dir = site({ "index.html": '<head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"/></head>', "terms/index.html": "t", "_next/static/chunks/a.js": "x", _headers: "/*" });
  assert.deepEqual(localFiles(dir).map((x) => x.path).sort(), ["_headers", "_next/static/chunks/a.js", "index.html", "terms/index.html"]);
  const plan = run(["--dir", dir]);
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(plan.stderr, "");
  assert.match(plan.stdout, /^blockula\.app: 3 files, .*, in 1 request\n/);
  assert.match(plan.stdout, /\+ _next\/static\/chunks\/a\.js[^\n]*\n    \+ terms\/index\.html[^\n]*\n    \+ index\.html/);
  assert.match(plan.stdout, /! _headers: not uploaded/);
  assert.match(plan.stdout, /\(a plan: --apply uploads it/);
  assert.match(run(["--dir", dir, "--domain", "example.com"]).stdout, /^example\.com: 3 files/);

  for (const args of [["--apply"], ["--list"], ["--prune"], ["--apply", "--prune"]]) {
    for (const env of [{}, { PORKBUN_API_KEY: "pk1_only" }, { PORKBUN_SECRET_API_KEY: "sk1_only" }]) {
      const r = run(["--dir", dir, ...args], env);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, /PORKBUN_API_KEY and PORKBUN_SECRET_API_KEY must both be set/);
      assert.ok(!/pk1_only|sk1_only/.test(r.stdout + r.stderr));
    }
  }
});

test("the script refuses an export that isn't finished, a bad domain and an unknown flag", () => {
  const unfinished = run(["--dir", site({ "index.html": "<head></head>" })]);
  assert.equal(unfinished.status, 1);
  assert.match(unfinished.stderr, /no Content-Security-Policy: scripts\/site-export\.mjs hasn't run/);
  assert.match(run(["--dir", site({ "a.js": "x" })]).stderr, /index\.html is missing: build the site first/);
  const dir = site({ "index.html": '<meta http-equiv="Content-Security-Policy" content="x"/>' });
  assert.match(run(["--dir", dir, "--domain", "blockula.app/../x"]).stderr, /isn't a domain name/);
  assert.match(run(["--dir", dir, "--aply"]).stderr, /unknown argument --aply/);
});
