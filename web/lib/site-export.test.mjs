// scripts/site-export.mjs: the static project site's Content-Security-Policy (each page's inline
// scripts by hash, in a meta tag), the header files for hosts that send headers, and the 404 page
// that sends every other path home. Run with `npm test -w @blockula/web`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { FRAME_HEADER, HEADER_ONLY_DIRECTIVES, STATIC_HEADERS, policyDirectives, siteOrigins } from "./csp-policy.ts";
import { SITE_PAGES, caddySnippet, hashSources, headersFile, inlineBlocks, metaPolicy, notFoundPage, pageHashes, siteHeaders, sitePolicy, unhashable, withMetaCsp } from "../../scripts/site-export.mjs";

const sha = (s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;
const page = (body = "") =>
  `<!DOCTYPE html><html lang="en" data-site="project"><head><meta charSet="utf-8"/><link rel="stylesheet" href="/a.css"/><script src="/_next/static/chunks/a.js" async=""></script></head><body>${body}<script>self.__next_f.push([1,"a<b"])</script><script id="x">self.y=2</script><script src="/b.js"></script><script>self.__next_f.push([1,"a<b"])</script></body></html>`;

test("lib/csp.ts's nonce policy reads as it did before lib/csp-policy.ts held its directives", () => {
  assert.equal(
    policyDirectives({ script: ["'nonce-N'", "'strict-dynamic'", "'wasm-unsafe-eval'"], style: ["'nonce-N'"], connect: ["https://demo.example", "https://demo.example"], frameAncestors: ["'none'"] }).join("; "),
    "default-src 'self'; script-src 'self' 'nonce-N' 'strict-dynamic' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'nonce-N'; font-src 'self'; img-src 'self' data:; connect-src 'self' https://demo.example; frame-ancestors 'none'; frame-src 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  );
  assert.deepEqual(siteOrigins("https://demo.example/", [{ rpc: "https://a.example/x" }, { rpc: "https://demo.example" }]), ["https://demo.example", "https://a.example"]);
  assert.deepEqual(siteOrigins(undefined, []), []);
});

test("inline scripts are the ones without src, read as the browser hashes them", () => {
  assert.deepEqual(inlineBlocks(page()), ['self.__next_f.push([1,"a<b"])', "self.y=2", 'self.__next_f.push([1,"a<b"])']);
  assert.deepEqual(inlineBlocks("<script>\n a \n</script><scripted>no</scripted><script src=x></script>"), ["\n a \n"]);
  assert.deepEqual(inlineBlocks("<p>none</p>"), []);
  assert.deepEqual(inlineBlocks("<style>a{}</style><script>s</script>", "style"), ["a{}"]);
  // Each text once, hashed as UTF-8.
  assert.deepEqual(pageHashes(page()).script, [sha('self.__next_f.push([1,"a<b"])'), sha("self.y=2")]);
  assert.deepEqual(hashSources(["é"]), [sha(Buffer.from("é", "utf8"))]);
  assert.deepEqual(pageHashes(page()).style, []);
});

test("a page's meta policy allows its own inline scripts by hash, and nothing header-only", () => {
  const html = withMetaCsp(page(), ["https://demo.example"]);
  const m = /<head><meta charSet="utf-8"\/><meta http-equiv="Content-Security-Policy" content="([^"]*)"\/><link/.exec(html);
  assert.ok(m, "first in <head>, right after the charset, before any script or stylesheet");
  const csp = m[1].replace(/&amp;/g, "&");
  for (const s of inlineBlocks(html)) assert.ok(csp.includes(sha(s)), s);
  assert.match(csp, /script-src 'self' 'sha256-[^;]+ 'wasm-unsafe-eval';/);
  assert.match(csp, /connect-src 'self' https:\/\/demo\.example;/);
  assert.match(csp, /style-src 'self';/);
  for (const d of ["default-src 'self'", "frame-src 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'"]) assert.ok(csp.split("; ").includes(d), d);
  assert.ok(!/nonce-|unsafe-inline|'unsafe-eval'|strict-dynamic/.test(csp), csp);
  // A browser ignores these in a meta tag, so the tag doesn't pretend to set them.
  for (const d of HEADER_ONLY_DIRECTIVES) assert.ok(!csp.includes(d), d);
  assert.ok(sitePolicy({ script: [], connect: [] }).includes("frame-ancestors 'none'"), "the header policy has it");
  assert.ok(!metaPolicy(sitePolicy({ script: [], connect: [] })).includes("frame-ancestors"));
  // The rest of the page is untouched, and a second run changes nothing.
  assert.equal(html.replace(m[0], '<head><meta charSet="utf-8"/><link'), page());
  assert.equal(withMetaCsp(html, ["https://demo.example"]), html);
  // Another page's scripts aren't allowed on this one.
  assert.ok(!csp.includes(sha("self.other=1")));
  assert.ok(withMetaCsp(page("<script>self.other=1</script>"), []).includes(sha("self.other=1").slice(1, -1)));
});

test("a page without a charset gets the policy first; one with no head, or a script before it, is refused", () => {
  assert.match(withMetaCsp("<html><head><title>t</title></head></html>", []), /<head><meta http-equiv="Content-Security-Policy"/);
  assert.throws(() => withMetaCsp("<html><body>x</body></html>", []), /no <head>/);
  assert.throws(() => withMetaCsp("<script>x</script><head></head>", []), /before <head>/);
});

test("what no hash can allow is found", () => {
  assert.deepEqual(unhashable(page()), []);
  assert.deepEqual(unhashable('<a onclick="x()">'), ["an inline event handler"]);
  assert.deepEqual(unhashable('<p style="color:red">'), ["a style attribute"]);
  assert.deepEqual(unhashable('<a href="javascript:x()">'), ["a javascript: URL"]);
  assert.deepEqual(unhashable('<p data-style="x" data-onclick="y">on="1" style="2"</p>'), []);
});

test("the header files carry the whole policy for every page, and the static headers", () => {
  const a = pageHashes(page());
  const b = pageHashes(page("<script>self.other=1</script>"));
  const headers = siteHeaders([a, b], ["https://demo.example"]);
  const csp = headers[0].value;
  assert.equal(headers[0].key, "Content-Security-Policy");
  for (const h of [...a.script, ...b.script]) assert.ok(csp.includes(h), h);
  assert.equal(csp.split(sha("self.y=2")).length, 2, "each hash once");
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /connect-src 'self' https:\/\/demo\.example;/);
  assert.deepEqual(headers.slice(1), [...STATIC_HEADERS, FRAME_HEADER]);

  const netlify = headersFile(headers);
  assert.match(netlify, /^# Generated by scripts\/site-export\.mjs[^\n]*\n\/\*\n  Content-Security-Policy: default-src 'self'; /);
  for (const h of headers) assert.ok(netlify.includes(`\n  ${h.key}: ${h.value}\n`), h.key);

  const caddy = caddySnippet(headers);
  assert.match(caddy, /^# Generated by scripts\/site-export\.mjs/);
  for (const h of headers) assert.ok(caddy.includes(`\n\t${h.key} "${h.value}"\n`), h.key);
  assert.match(caddy, /redir @missing \/ 307\nfile_server\n$/);
  assert.match(caddySnippet([{ key: "X", value: 'a "b" \\' }]), /\tX "a \\"b\\" \\\\"/);
});

test("404.html sends visitors home with a refresh and a link, and runs no script", () => {
  const html = notFoundPage();
  assert.match(html, /<meta http-equiv="refresh" content="0; url=\/"\/>/);
  assert.match(html, /<a href="\/">/);
  assert.match(html, /<meta name="robots" content="noindex"\/>/);
  assert.deepEqual(inlineBlocks(html), []);
  assert.deepEqual(unhashable(html), []);
  assert.ok(html.indexOf('charset="utf-8"') < 100);
  const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)[1];
  assert.match(csp, /^default-src 'none'; /);
  assert.ok(!csp.includes("script-src"), "default-src 'none' covers scripts");
  const [style] = inlineBlocks(html, "style");
  assert.ok(csp.includes(`style-src ${sha(style)}`), "its one inline style, by hash");
});

const script = fileURLToPath(new URL("../../scripts/site-export.mjs", import.meta.url));
const run = (dir, env = {}) => spawnSync(process.execPath, [script, dir], { encoding: "utf8", env: { ...process.env, NEXT_PUBLIC_DEMO_NODE: "", BLOCKULA_CHAINS_DIR: "e2e/fixtures/chains-empty", ...env } });
function exported(extra = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), "site-export-")), "out-site");
  const files = { ...Object.fromEntries(SITE_PAGES.map((p) => [p, page(`<script>self.page=${JSON.stringify(p)}</script>`)])), "404.html": "<html>next's</html>", "404/index.html": "x", "_not-found/index.html": "x", "blackjack/poster.png": "x", "_next/static/chunks/a.js": "x", "icon.svg": "<svg/>", ...extra };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

test("the script finishes an export: policies in every page, 404.html, header files, and only the site's files", () => {
  const dir = exported();
  const r = run(dir, { NEXT_PUBLIC_DEMO_NODE: "https://demo.example" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "", "no warnings");
  assert.match(r.stdout, /connect-src: 'self' https:\/\/demo\.example\n/);
  for (const p of SITE_PAGES) {
    const html = readFileSync(join(dir, p), "utf8");
    const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)[1];
    for (const s of inlineBlocks(html)) assert.ok(csp.includes(sha(s)), `${p}: ${s}`);
    assert.match(csp, /connect-src 'self' https:\/\/demo\.example;/);
  }
  assert.equal(readFileSync(join(dir, "404.html"), "utf8"), notFoundPage());
  for (const gone of ["404", "_not-found", "blackjack"]) assert.ok(!existsSync(join(dir, gone)), gone);
  assert.ok(existsSync(join(dir, "_next/static/chunks/a.js")) && existsSync(join(dir, "icon.svg")));
  const headers = readFileSync(join(dir, "_headers"), "utf8");
  for (const p of SITE_PAGES) assert.ok(headers.includes(sha(`self.page=${JSON.stringify(p)}`)), p);
  assert.match(headers, /frame-ancestors 'none'/);
  assert.match(readFileSync(`${dir}.Caddyfile`, "utf8"), /Strict-Transport-Security "max-age=63072000; includeSubDomains"/);

  // Again, on its own output: the same bytes.
  const before = SITE_PAGES.map((p) => readFileSync(join(dir, p), "utf8"));
  assert.equal(run(dir, { NEXT_PUBLIC_DEMO_NODE: "https://demo.example" }).status, 0);
  assert.deepEqual(SITE_PAGES.map((p) => readFileSync(join(dir, p), "utf8")), before);
  assert.equal(readFileSync(join(dir, "_headers"), "utf8"), headers);

  // The listed chains' nodes join connect-src, as in the Next build (next.config.ts siteChains).
  const listed = run(exported(), { BLOCKULA_CHAINS_DIR: "e2e/fixtures/chains" });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /connect-src: 'self' https:\/\/\S+ https:\/\/\S+/);
});

test("the script refuses an export that isn't the site's", () => {
  const wallet = run(exported({ "send/index.html": page() }));
  assert.equal(wallet.status, 1);
  assert.match(wallet.stderr, /send\/index\.html isn't one of the site's pages/);
  const attr = run(exported({ "terms/index.html": page('<p style="color:red">x</p>') }));
  assert.equal(attr.status, 1);
  assert.match(attr.stderr, /terms\/index\.html has a style attribute/);
  const empty = run(join(mkdtempSync(join(tmpdir(), "site-export-")), "nothing"));
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /index\.html is missing/);
  const node = run(exported(), { NEXT_PUBLIC_DEMO_NODE: "http://demo.example" });
  assert.notEqual(node.status, 0);
  assert.match(node.stderr, /NEXT_PUBLIC_DEMO_NODE/);
});
