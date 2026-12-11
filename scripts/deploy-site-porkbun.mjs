#!/usr/bin/env node
// Uploads the project site's static export (web/out-site, `npm run build:site -w @blockula/web`)
// to Porkbun's static hosting for blockula.app, through Porkbun's API:
//
//   node scripts/deploy-site-porkbun.mjs                    prints the plan: files, sizes, batches (no network)
//   PORKBUN_API_KEY=… PORKBUN_SECRET_API_KEY=… node scripts/deploy-site-porkbun.mjs --apply
//   … --list             also reads what the host holds now and says what's stale (reads only)
//   … --prune            with --apply, deletes the stale files after the upload; without, names them
//   … --domain <name>    another domain's hosting (default blockula.app)
//   … --dir <path>       another export (default web/out-site)
//
// The API (https://porkbun.com/api/json/v3/documentation, "hosting"):
//   POST /hosting/deploy/{domain}      { apikey, secretapikey, files: [{ path, content: base64 }] }
//     writes each file at its path (a file already there is replaced; nothing else is removed), at
//     most 10 MB a request, so a site goes up in batches. A file type it doesn't take is skipped,
//     not an error; the site's assets go first and its pages last, so a page never names a file
//     that isn't up yet.
//   POST /hosting/files/{domain}       { path }  → the names under one directory
//   POST /hosting/deleteFile/{domain}  { path, recursive? }
//
// The keys come from the environment only and are never printed (an answer that echoes one is
// masked). Nothing under .well-known/ is ever deleted: Porkbun and certificates keep files there.
// web/lib/site-deploy.test.mjs tests the plan and the calls against a fake API; nothing here is
// run against Porkbun in tests.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const API = "https://api.porkbun.com/api/json/v3";
/** The file types Porkbun's static hosting takes (its API documentation's list); any other is skipped. */
export const ALLOWED = new Set(
  "html htm css js mjs cjs json jsonl map txt md csv xml xsl rss atom svg webmanifest vtt wasm png jpg jpeg gif webp avif ico bmp woff woff2 ttf otf eot pdf".split(" "),
);
/** A request's body stays under this: Porkbun's limit is 10 MB, and this leaves room for the keys and rounding. */
export const MAX_REQUEST_BYTES = 9_000_000;
/** Deleted by nobody: Porkbun's own manifest and certificate challenges live here. */
const KEPT_REMOTE = /^\.well-known(\/|$)/;

const ext = (path) => (/\.([a-z0-9]+)$/i.exec(path.split("/").pop()) ?? [])[1]?.toLowerCase();
const b64len = (n) => 4 * Math.ceil(n / 3);
/** What one file adds to a deploy request's JSON body. */
export const entryBytes = (f) => Buffer.byteLength(JSON.stringify({ path: f.path, content: "" })) + b64len(f.size) + 1;

/** Why Porkbun wouldn't take this file, if it wouldn't. */
export function refusal(f, max = MAX_REQUEST_BYTES) {
  if (/[%\\\u0000-\u001f]|(^|\/)\.\.?(\/|$)/.test(f.path)) return "its path has a character Porkbun refuses";
  const e = ext(f.path);
  if (!e) return "it has no file extension (Porkbun takes static web file types only)";
  if (!ALLOWED.has(e)) return `Porkbun doesn't take .${e} files`;
  if (entryBytes(f) > max) return "it's too large for one request";
  return null;
}

/** Assets first, then the pages, the front page last: a page is never up before what it loads. */
function order(a, b) {
  const rank = (p) => (p === "index.html" ? 2 : p.endsWith(".html") ? 1 : 0);
  return rank(a.path) - rank(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/**
 * The upload, planned: `files` are `{ path, size }`. Each batch is one request under `max` bytes;
 * `skipped` are the files Porkbun wouldn't take, each with why.
 */
export function planDeploy(files, max = MAX_REQUEST_BYTES) {
  const skipped = [];
  const batches = [];
  let room = 0;
  for (const f of [...files].sort(order)) {
    const why = refusal(f, max);
    if (why) {
      skipped.push({ path: f.path, why });
      continue;
    }
    const n = entryBytes(f);
    if (!batches.length || n > room) {
      batches.push([]);
      room = max;
    }
    batches.at(-1).push(f);
    room -= n;
  }
  return { batches, skipped, upload: batches.flat() };
}

/**
 * What the host holds that the export doesn't: `remote` is every file's path there, `local` the
 * paths being uploaded. A whole directory the export has nothing in is one entry, `dir/`.
 */
export function stale(remote, local) {
  const keep = new Set(local);
  const dirs = new Set(local.flatMap((p) => p.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  const out = new Set();
  for (const path of remote) {
    if (keep.has(path) || KEPT_REMOTE.test(path)) continue;
    const parts = path.split("/");
    // The topmost directory the export has nothing under, else the file itself.
    const gone = parts.slice(0, -1).findIndex((_, i) => !dirs.has(parts.slice(0, i + 1).join("/")));
    out.add(gone < 0 ? path : `${parts.slice(0, gone + 1).join("/")}/`);
  }
  return [...out].sort();
}

/** Every file under `dir` as `{ path, size }`, paths relative to it with `/`. */
export function localFiles(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? localFiles(p, base) : [{ path: relative(base, p).split("\\").join("/"), size: statSync(p).size }];
  });
}

/**
 * Porkbun's hosting API for one domain. `fetch` is the global one unless a test passes its own;
 * the keys go in each request's body and nowhere else.
 */
export function porkbun({ domain, apikey, secretapikey, fetch: fetch_ = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const mask = (s) => [apikey, secretapikey].filter(Boolean).reduce((t, k) => t.split(k).join("***"), String(s));
  async function post(path, body) {
    for (let attempt = 1; ; attempt++) {
      let res;
      let text;
      try {
        res = await fetch_(`${API}${path}/${domain}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ apikey, secretapikey, ...body }),
          signal: AbortSignal.timeout(120_000),
        });
        text = await res.text();
      } catch (e) {
        throw new Error(mask(`Porkbun didn't answer ${path}: ${e.message}`));
      }
      // Busy (429, with how long to wait) or a passing fault: these calls are safe to make again.
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await wait(Math.min(60, Number(res.headers?.get?.("retry-after")) || 2 ** attempt) * 1000);
        continue;
      }
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      if (!res.ok || json?.status !== "SUCCESS") throw new Error(mask(`Porkbun answered ${res.status} to ${path}: ${text.slice(0, 300)}`));
      return json;
    }
  }
  return {
    /** One batch. Returns what Porkbun says it wrote and what it skipped. */
    async deploy(batch, read) {
      const r = await post("/hosting/deploy", { files: batch.map((f) => ({ path: f.path, content: read(f.path).toString("base64") })) });
      return { deployed: r.deployed ?? [], skipped: r.skipped ?? [] };
    },
    /**
     * Every file's path on the host. The API lists one directory's names at a time and doesn't
     * say which are directories: a name with a file type Porkbun takes is a file, any other is
     * listed as a directory.
     */
    async files() {
      const out = [];
      const todo = [""];
      for (let calls = 0; todo.length; calls++) {
        if (calls >= 500) throw new Error("more than 500 directories on the host: stopping");
        const dir = todo.shift();
        const r = await post("/hosting/files", { path: dir });
        for (const entry of r.files ?? []) {
          const name = String(typeof entry === "string" ? entry : (entry?.name ?? entry?.path ?? "")).replace(/^\/+|\/+$/g, "");
          if (!name || name === "." || name === "..") continue;
          const path = dir ? `${dir}/${name.split("/").pop()}` : name;
          if (ALLOWED.has(ext(path) ?? "")) out.push(path);
          else todo.push(path);
        }
      }
      return out.sort();
    },
    /** Deletes one stale file, or (a path ending in `/`) a directory and everything in it. */
    async remove(path) {
      const dir = path.endsWith("/");
      // A directory of over 2,000 items takes more than one call.
      for (let i = 0; i < 20; i++) {
        try {
          return await post("/hosting/deleteFile", dir ? { path: path.slice(0, -1), recursive: true } : { path });
        } catch (e) {
          if (!dir || !/HOSTING_DIR_NOT_EMPTY/.test(e.message)) throw e;
        }
      }
      throw new Error(`${path} still isn't empty after 20 calls`);
    },
  };
}

const mib = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MiB` : `${(n / 1024).toFixed(1)} KiB`);

/** The plan as the dry run prints it. */
export function planText({ batches, skipped, upload }, domain) {
  const lines = [`${domain}: ${upload.length} file${upload.length === 1 ? "" : "s"}, ${mib(upload.reduce((n, f) => n + f.size, 0))}, in ${batches.length} request${batches.length === 1 ? "" : "s"}`];
  batches.forEach((b, i) => {
    lines.push(`  request ${i + 1}: ${b.length} file${b.length === 1 ? "" : "s"}, ${mib(b.reduce((n, f) => n + entryBytes(f), 0))} as sent`);
    for (const f of b) lines.push(`    + ${f.path} (${mib(f.size)})`);
  });
  for (const s of skipped) lines.push(`  ! ${s.path}: not uploaded: ${s.why}`);
  return lines.join("\n");
}

async function main(argv) {
  const die = (msg) => {
    console.error(`✗ ${msg}`);
    process.exit(1);
  };
  const flag = (name) => argv.includes(name);
  const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const known = ["--apply", "--list", "--prune", "--domain", "--dir"];
  for (const [i, a] of argv.entries()) if (!known.includes(a) && !["--domain", "--dir"].includes(argv[i - 1])) die(`unknown argument ${a} (${known.join(", ")})`);
  const apply = flag("--apply");
  const prune = flag("--prune");
  const list = flag("--list") || prune;
  const domain = value("--domain") ?? "blockula.app";
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) die(`${JSON.stringify(domain)} isn't a domain name`);
  const dir = resolve(value("--dir") ?? join(fileURLToPath(new URL("..", import.meta.url)), "web/out-site"));

  // Only a finished export goes up: the site's front page, with the policy scripts/site-export.mjs gave it.
  const home = join(dir, "index.html");
  if (!existsSync(home)) die(`${home} is missing: build the site first (npm run build:site -w @blockula/web).`);
  if (!/<meta http-equiv="Content-Security-Policy"/.test(readFileSync(home, "utf8"))) die(`${home} has no Content-Security-Policy: scripts/site-export.mjs hasn't run on this export.`);

  const plan = planDeploy(localFiles(dir));
  console.log(planText(plan, domain));

  const apikey = process.env.PORKBUN_API_KEY;
  const secretapikey = process.env.PORKBUN_SECRET_API_KEY;
  if ((apply || list) && !(apikey && secretapikey)) die("PORKBUN_API_KEY and PORKBUN_SECRET_API_KEY must both be set (in the environment only).");
  if (!apply && !list) {
    console.log("(a plan: --apply uploads it; --list reads what the host holds now)");
    return;
  }
  const host = porkbun({ domain, apikey, secretapikey });
  try {
    if (apply) {
      for (const [i, batch] of plan.batches.entries()) {
        const r = await host.deploy(batch, (path) => readFileSync(join(dir, path)));
        console.log(`✓ request ${i + 1} of ${plan.batches.length}: ${r.deployed.length || batch.length} file${batch.length === 1 ? "" : "s"} written`);
        // A file Porkbun didn't write is a site with a hole in it: say which, and fail.
        if (r.skipped.length) die(`Porkbun skipped ${r.skipped.length} file${r.skipped.length === 1 ? "" : "s"}: ${JSON.stringify(r.skipped).slice(0, 500)}`);
      }
    }
    if (list) {
      const old = stale(await host.files(), plan.upload.map((f) => f.path));
      if (!old.length) console.log("✓ nothing stale on the host");
      for (const path of old) {
        console.log(`- ${path}${apply && prune ? " (deleted)" : " (stale)"}`);
        if (apply && prune) await host.remove(path);
      }
      if (old.length && !(apply && prune)) console.log(`(${old.length} stale: --apply --prune deletes ${old.length === 1 ? "it" : "them"})`);
    }
  } catch (e) {
    die(e.message);
  }
  if (apply) console.log(`✓ https://${domain}/ deployed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
