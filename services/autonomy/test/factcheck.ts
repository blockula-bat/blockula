// The two-node fact check, offline: it passes only when both nodes are on the pinned chain and
// give every claim the value the draft states, and it fails closed on everything else.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDrafts, type Draft } from "../src/drafts.js";
import { FactChecker } from "../src/factcheck.js";
import { buildFactPack, type NodeClient } from "../src/facts.js";
import { fakeNode, fakeRepo, type FakeChain } from "./fake.js";

const CHAIN = "blockula-demo-2";

async function setup(a: FakeChain = {}, b: FakeChain = a, drafted: FakeChain = a) {
  const repo = fakeRepo();
  const drafts = buildDrafts(await buildFactPack(fakeNode("drafting-node", drafted), { chainId: CHAIN, repoRoot: repo.root }));
  const nodes = [fakeNode("node-a", a), fakeNode("node-b", b)];
  const checker = (list: readonly NodeClient[] = nodes) => new FactChecker({ nodes: list, chainId: CHAIN, repoRoot: repo.root });
  const draft = (id: string): Draft => drafts.find((d) => d.id === id)!;
  return { repo, drafts, nodes, checker, draft };
}

test("two agreeing nodes on the pinned chain pass every draft", async () => {
  const s = await setup();
  try {
    const c = s.checker();
    for (const d of s.drafts) {
      const r = await c.check(d);
      assert.deepEqual(r.failures, [], d.id);
      assert.ok(r.ok && r.claims.length === d.claims.length && r.claims.every((x) => x.ok));
    }
    const r = await c.check(s.draft("validators"));
    assert.deepEqual(r.claims[0], { claim: "validators", expected: 9, got: [9, 9], ok: true });
    assert.deepEqual(r.heights, [{ node: "node-a", height: 1_483_696 }, { node: "node-b", height: 1_483_696 }]);
    // One run reads each endpoint once per node, however many drafts use it.
    assert.equal(s.nodes[0].calls.filter((e) => e === "/api/status").length, 1);
  } finally {
    s.repo.done();
  }
});

test("a second node that is unset fails every chain claim", async () => {
  const s = await setup();
  try {
    for (const nodes of [[], [s.nodes[0]], [s.nodes[0], s.nodes[0]], [s.nodes[0], s.nodes[1], s.nodes[1]]]) {
      const r = await s.checker(nodes).check(s.draft("validators"));
      assert.equal(r.ok, false);
      assert.match(r.failures[0], /needs two nodes|same node/);
    }
    // No request was made to decide that.
    assert.deepEqual(s.nodes[0].calls, []);
    // A draft with repository claims only doesn't need the nodes.
    assert.equal((await s.checker([]).check(s.draft("release"))).ok, true);
  } finally {
    s.repo.done();
  }
});

test("disagreeing nodes kill the draft", async () => {
  const s = await setup({ validators: 9 }, { validators: 8 });
  try {
    const r = await s.checker().check(s.draft("validators"));
    assert.equal(r.ok, false);
    assert.match(r.failures.join(" "), /the two nodes disagree on validators \(9 and 8\)/);
    // The claims both agree on still pass.
    assert.equal((await s.checker().check(s.draft("hunts"))).ok, true);
  } finally {
    s.repo.done();
  }
});

test("nodes that agree with each other but not with the draft kill it", async () => {
  // The draft was built from a node that said 12; both checking nodes say 9.
  const s = await setup({}, {}, { validators: 12 });
  try {
    const r = await s.checker().check(s.draft("validators"));
    assert.equal(r.ok, false);
    assert.match(r.failures.join(" "), /validators is 9 on both nodes, and the draft says 12/);
  } finally {
    s.repo.done();
  }
});

test("a node on another chain, with another genesis, or that fails, kills every chain claim", async () => {
  for (const [b, why] of [[{ chainId: "blockula-1" }, /node-b is on another chain/], [{ genesisHash: "00".repeat(32) }, /different genesis hashes/], [{ fail: "/api/status" }, /didn't answer/], [{ fail: "/api/validators" }, /didn't answer/]] as [FakeChain, RegExp][]) {
    const s = await setup({}, b, {});
    try {
      const r = await s.checker().check(s.draft("validators"));
      assert.equal(r.ok, false);
      assert.match(r.failures.join(" "), why);
    } finally {
      s.repo.done();
    }
  }
});

test("an unsourced digit kills the draft", async () => {
  const s = await setup();
  try {
    const d = s.draft("validators");
    const extra = await s.checker().check({ ...d, text: d.text.replace("right now", "right now, up from 2") });
    assert.equal(extra.ok, false);
    assert.match(extra.failures.join(" "), /digits no claim covers: 2/);
    // A number written into the text that isn't the claim's value.
    const wrong = await s.checker().check({ ...d, text: d.text.replace(/^9 /, "90 ") });
    assert.equal(wrong.ok, false);
    // A claim whose text isn't in the draft, and one written as something other than its value.
    const missing = await s.checker().check({ ...d, text: d.text.replace("9 validators", "Nine validators") });
    assert.match(missing.failures.join(" "), /claim validators's text isn't in the draft/);
    const forged = await s.checker().check({ ...d, text: d.text.replace(/^9 /, "12 "), claims: d.claims.map((c) => (c.id === "validators" ? { ...c, span: "12" } : c)) });
    assert.match(forged.failures.join(" "), /is written "12", which isn't its value/);
  } finally {
    s.repo.done();
  }
});

test("repository claims are read again from the files", async () => {
  const s = await setup();
  try {
    const d = s.draft("release");
    assert.equal((await s.checker().check(d)).ok, true);
    const stale = await s.checker().check({ ...d, text: d.text.replace("v1.0.17", "v1.0.16"), claims: d.claims.map((c) => (c.id === "version" ? { ...c, span: "v1.0.16", value: "1.0.16" } : c)) });
    assert.match(stale.failures.join(" "), /newest version is 1\.0\.17, and the draft says 1\.0\.16/);
    const gone = await s.checker().check({ ...d, claims: [...d.claims, { id: "ghost-doc", span: "CHANGELOG.md", value: "docs/NOPE.md", source: { kind: "repo", file: "docs/NOPE.md", what: "path_exists" } }] });
    assert.match(gone.failures.join(" "), /docs\/NOPE\.md isn't in the repository/);
    const outside = await s.checker().check({ ...d, claims: [...d.claims, { id: "escape", span: "CHANGELOG.md", value: "../x", source: { kind: "repo", file: "../x", what: "path_exists" } }] });
    assert.match(outside.failures.join(" "), /isn't a path inside the repository/);
  } finally {
    s.repo.done();
  }
});
