// Reading the treasury balance, offline: two endpoints must agree, and only reads are ever sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DisagreeError, httpRpc, readBalance } from "../src/base.js";
import { TREASURY, USDC, fakeBase } from "./fake.js";

const req = { chainId: 8453, token: USDC, holder: TREASURY, confirmations: 30 };

test("the balance is read at a confirmed block both endpoints agree on", async () => {
  const [a, b] = [fakeBase("a", { head: 1_000 }), fakeBase("b", { head: 990 })];
  const r = await readBalance([a, b], req);
  assert.equal(r.microUsdc, 21_000_000n);
  // The lower head, minus the confirmations.
  assert.equal(r.block, 960);
  assert.deepEqual(r.endpoints, ["a", "b"]);
  // Nothing but the four reads was asked of either endpoint.
  for (const rpc of [a, b]) assert.deepEqual([...new Set(rpc.calls)].sort(), ["eth_blockNumber", "eth_call", "eth_chainId", "eth_getBlockByNumber"]);
});

test("a disagreement on the balance, the block hash or the chain reads nothing", async () => {
  await assert.rejects(readBalance([fakeBase("a"), fakeBase("b", { microUsdc: 500_000_000n })], req), DisagreeError);
  await assert.rejects(readBalance([fakeBase("a"), fakeBase("b", { hash: `0x${"cd".repeat(32)}` })], req), /disagree on block 970's hash/);
  await assert.rejects(readBalance([fakeBase("a"), fakeBase("b", { chainId: 1 })], req), /disagree on the chain id/);
});

test("endpoints on another chain, or one that fails, read nothing", async () => {
  await assert.rejects(readBalance([fakeBase("a", { chainId: 1 }), fakeBase("b", { chainId: 1 })], req), /are on chain 1, not 8453/);
  await assert.rejects(readBalance([fakeBase("a"), fakeBase("b", { fail: "eth_call" })], req), /eth_call failed/);
  await assert.rejects(readBalance([fakeBase("a", { head: 10 }), fakeBase("b", { head: 10 })], req), /shorter than the confirmations/);
  await assert.rejects(readBalance([fakeBase("a"), fakeBase("b")], { ...req, holder: "boo1notbase" }), /0x addresses/);
});

test("the HTTP client refuses every method that isn't a read, before any request", async () => {
  let sent = 0;
  const rpc = httpRpc("https://rpc.invalid/secret-key", { fetch: (async () => (sent++, new Response(JSON.stringify({ result: "0x2105" })))) as typeof fetch });
  for (const method of ["eth_sendRawTransaction", "eth_sendTransaction", "eth_sign", "personal_sign", "eth_getLogs"]) await assert.rejects(rpc.request(method, []), /isn't a read this package makes/);
  assert.equal(sent, 0);
  assert.equal(await rpc.request("eth_chainId", []), "0x2105");
  assert.equal(sent, 1);
  // The URL's path can hold an API key: only the host names the endpoint.
  assert.equal(rpc.name, "rpc.invalid");
});

test("an HTTP error or a JSON-RPC error is an error, without the URL", async () => {
  const failing = httpRpc("https://rpc.invalid/secret-key", { fetch: (async () => new Response("no", { status: 429 })) as typeof fetch });
  await assert.rejects(failing.request("eth_chainId", []), (e: Error) => /answered 429/.test(e.message) && !e.message.includes("secret-key"));
  const erroring = httpRpc("https://rpc.invalid/", { fetch: (async () => new Response(JSON.stringify({ error: { message: "rate limited" } }))) as typeof fetch });
  await assert.rejects(erroring.request("eth_chainId", []), /rate limited/);
});
