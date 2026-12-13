/**
 * Reading the treasury's USDC balance on Base, read-only, the way the donation service reads
 * Base (`services/donations/src/base.ts`, `watcher.ts`): two endpoints are asked and must agree.
 *
 * - Both must be on the chain asked for (8453).
 * - The block read is the lower of their two heads minus `confirmations`.
 * - Both must give that block the same hash and the same `balanceOf(treasury)`.
 *
 * Anything else throws, and nothing of either answer is used. This module holds no key and sends
 * no transaction: the only methods it calls are `eth_chainId`, `eth_blockNumber`,
 * `eth_getBlockByNumber` and `eth_call`.
 */

/** One JSON-RPC endpoint. `name` is its host: a URL can hold an API key, so it is never logged. */
export interface BaseRpc {
  readonly name: string;
  request(method: string, params: readonly unknown[]): Promise<unknown>;
}

export class RpcError extends Error {
  constructor(
    readonly rpc: string,
    message: string,
  ) {
    super(`${rpc}: ${message}`);
    this.name = "RpcError";
  }
}

/** The two endpoints gave different answers: nothing is used. */
export class DisagreeError extends Error {
  constructor(what: string) {
    super(`the two Base endpoints disagree on ${what}: the balance was not read`);
    this.name = "DisagreeError";
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "(bad url)";
  }
}

/** The only methods this package ever sends to Base. */
const READ_ONLY_METHODS = new Set(["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_call"]);

/** A JSON-RPC endpoint over HTTP. Refuses any method that isn't one of the four reads. */
export function httpRpc(url: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): BaseRpc {
  const name = hostOf(url);
  let id = 0;
  return {
    name,
    async request(method, params) {
      if (!READ_ONLY_METHODS.has(method)) throw new RpcError(name, `${method} isn't a read this package makes`);
      let res: Response;
      try {
        res = await (opts.fetch ?? fetch)(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000) });
      } catch (e) {
        throw new RpcError(name, `${method} didn't answer (${(e as Error).name})`);
      }
      if (!res.ok) throw new RpcError(name, `${method} answered ${res.status}`);
      let body: { result?: unknown; error?: { code?: unknown; message?: unknown } };
      try {
        body = (await res.json()) as typeof body;
      } catch {
        throw new RpcError(name, `${method} didn't answer with JSON`);
      }
      if (body === null || typeof body !== "object") throw new RpcError(name, `${method} didn't answer with JSON`);
      if (body.error) throw new RpcError(name, `${method} failed: ${String(body.error.message ?? body.error.code).slice(0, 200)}`);
      return body.result;
    },
  };
}

const QUANTITY = /^0x(0|[1-9a-f][0-9a-f]*)$/;
const HASH = /^0x[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** `balanceOf(address)`. */
const BALANCE_OF = "0x70a08231";
/** More USDC than exists: an answer above it is refused. */
const MAX_MICRO = 10n ** 18n;

function quantity(v: unknown, what: string, rpc: string): number {
  if (typeof v !== "string" || !QUANTITY.test(v)) throw new RpcError(rpc, `${what} isn't a number`);
  const n = Number(BigInt(v));
  if (!Number.isSafeInteger(n)) throw new RpcError(rpc, `${what} is out of range`);
  return n;
}

export interface BalanceRequest {
  chainId: number;
  /** The token's address on Base (USDC). */
  token: string;
  holder: string;
  confirmations: number;
}

export interface BalanceReading {
  microUsdc: bigint;
  block: number;
  blockHash: string;
  endpoints: [string, string];
}

/** The holder's token balance at a confirmed block, as both endpoints give it. */
export async function readBalance(rpcs: readonly [BaseRpc, BaseRpc], req: BalanceRequest): Promise<BalanceReading> {
  if (!ADDRESS.test(req.token) || !ADDRESS.test(req.holder)) throw new Error("the token and the holder must be 0x addresses");
  if (!Number.isSafeInteger(req.confirmations) || req.confirmations < 0) throw new Error("confirmations must be a whole number");
  const both = async <T>(what: string, ask: (rpc: BaseRpc) => Promise<T>): Promise<[T, T]> => Promise.all([ask(rpcs[0]), ask(rpcs[1])]).then(([a, b]) => [a, b]);
  const same = async <T>(what: string, ask: (rpc: BaseRpc) => Promise<T>): Promise<T> => {
    const [a, b] = await both(what, ask);
    if (a !== b) throw new DisagreeError(what);
    return a;
  };

  const chain = await same("the chain id", async (r) => quantity(await r.request("eth_chainId", []), "the chain id", r.name));
  if (chain !== req.chainId) throw new Error(`the Base endpoints are on chain ${chain}, not ${req.chainId}`);

  const heads = await both("the head", async (r) => quantity(await r.request("eth_blockNumber", []), "the block number", r.name));
  const block = Math.min(heads[0], heads[1]) - req.confirmations;
  if (block < 0) throw new Error("the chain is shorter than the confirmations asked for");
  const tag = `0x${block.toString(16)}`;

  const blockHash = await same(`block ${block}'s hash`, async (r) => {
    const b = (await r.request("eth_getBlockByNumber", [tag, false])) as { hash?: unknown; number?: unknown } | null;
    if (b === null || typeof b !== "object" || typeof b.hash !== "string" || !HASH.test(b.hash.toLowerCase())) throw new RpcError(r.name, `block ${block} has no hash`);
    if (quantity(b.number, "the block's number", r.name) !== block) throw new RpcError(r.name, `asked for block ${block}, got another`);
    return b.hash.toLowerCase();
  });

  const data = `${BALANCE_OF}${"0".repeat(24)}${req.holder.slice(2).toLowerCase()}`;
  const balance = await same("the balance", async (r) => {
    const v = await r.request("eth_call", [{ to: req.token.toLowerCase(), data }, tag]);
    if (typeof v !== "string" || !/^0x[0-9a-f]{64}$/.test(v.toLowerCase())) throw new RpcError(r.name, "balanceOf didn't answer with one number");
    return BigInt(v).toString();
  });
  const microUsdc = BigInt(balance);
  if (microUsdc > MAX_MICRO) throw new Error("the balance is larger than any USDC balance can be");
  return { microUsdc, block, blockHash, endpoints: [rpcs[0].name, rpcs[1].name] };
}
