// The Content-Security-Policy's directives and the headers every response carries, with no
// imports: lib/csp.ts builds each response's policy from them (a nonce per request, proxy.ts), and
// scripts/site-export.mjs the static project site's (its inline scripts by hash, as
// node/src/wallet.rs does for the wallet a node serves).

/** The origins the project site's page may fetch from: its demo chain's node and the listed chains' nodes. */
export function siteOrigins(demoNode: string | undefined, chains: { rpc: string }[]): string[] {
  return [...new Set([...(demoNode ? [demoNode] : []), ...chains.map((c) => c.rpc)].map((u) => new URL(u).origin))];
}

/**
 * The policy's directives. `script` and `style` are what's allowed besides this origin's own
 * files (a nonce, or hashes); `connect` is who the page may fetch from besides this origin.
 */
export function policyDirectives(opts: { script: string[]; style: string[]; connect: string[]; frameAncestors: string[] }): string[] {
  return [
    "default-src 'self'",
    // 'wasm-unsafe-eval' lets WebAssembly compile (the Ghost Mode prover, lib/ghost/worker.ts), and nothing else: no JavaScript eval.
    `script-src ${["'self'", ...opts.script].join(" ")}`,
    // The prover runs in a Web Worker started from this origin's own files.
    "worker-src 'self'",
    `style-src ${["'self'", ...opts.style].join(" ")}`,
    "font-src 'self'",
    "img-src 'self' data:",
    `connect-src ${[...new Set(["'self'", ...opts.connect])].join(" ")}`,
    `frame-ancestors ${opts.frameAncestors.join(" ")}`,
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ];
}

/**
 * Directives a browser ignores in `<meta http-equiv="Content-Security-Policy">`: only a response
 * header can set them. A page whose policy is a meta tag goes without them (the static site,
 * scripts/site-export.mjs).
 */
export const HEADER_ONLY_DIRECTIVES = ["frame-ancestors", "report-uri", "report-to", "sandbox"];

/** Headers that don't change per request, set on every route (next.config.ts). */
export const STATIC_HEADERS: { key: string; value: string }[] = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  {
    key: "Permissions-Policy",
    value: "publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

/**
 * `X-Frame-Options: DENY`, on every route but `EMBED_PATH` (next.config.ts): the header can't
 * name who may frame a page, so the embed goes without it and its CSP's `frame-ancestors` decides.
 */
export const FRAME_HEADER = { key: "X-Frame-Options", value: "DENY" };
