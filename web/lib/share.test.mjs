// The share card's tags (lib/share.ts): Open Graph and X's summary_large_image, every URL
// absolute, and the copy rules (no coin value, "programs", no dash). Run with `npm test -w @blockula/web`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SHARE_IMAGE, SITE_SHARE_DESCRIPTION, shareMetadata } from "./share.ts";

test("a page's card names its title, description and the one image, absolutely", () => {
  const m = shareMetadata({ title: "Terms of Use · Blockula", description: "The terms.", path: "/terms", origin: "https://blockula.app" });
  assert.equal(m.title, "Terms of Use · Blockula");
  assert.equal(m.openGraph?.type, "website");
  assert.equal(m.openGraph?.siteName, "Blockula");
  assert.equal(m.openGraph?.url, "https://blockula.app/terms");
  assert.deepEqual(m.openGraph?.images, [SHARE_IMAGE]);
  assert.equal(m.twitter?.card, "summary_large_image");
  assert.equal(m.twitter?.site, "@BlockulaChain");
  assert.equal(m.twitter?.title, "Terms of Use · Blockula");
  assert.equal(m.twitter?.description, "The terms.");
  assert.equal(m.twitter?.images?.[0].url, "https://blockula.app/share/blockula.png");
  assert.deepEqual([SHARE_IMAGE.width, SHARE_IMAGE.height], [1200, 630]);
  assert.ok(SHARE_IMAGE.alt.length > 10);
});

test("no origin, no og:url (a served wallet, a node's explorer); the image is still blockula.app's", () => {
  const m = shareMetadata({ title: "Blockula Wallet", description: "d", path: "/", origin: null });
  assert.equal(m.openGraph?.url, undefined);
  assert.equal(m.openGraph?.images?.[0].url, "https://blockula.app/share/blockula.png");
});

test("a base path sits between the origin and the page", () => {
  assert.equal(shareMetadata({ title: "t", description: "d", path: "/x", origin: "https://w.example", basePath: "/wallet" }).openGraph?.url, "https://w.example/wallet/x");
});

test("the tab's title can differ from the card's", () => {
  const m = shareMetadata({ title: "Card", tabTitle: "Tab", description: "d" });
  assert.equal(m.title, "Tab");
  assert.equal(m.openGraph?.title, "Card");
});

test("the card's words follow the copy rules", () => {
  for (const text of [SITE_SHARE_DESCRIPTION, SHARE_IMAGE.alt]) {
    assert.ok(!/mainnet|demo|example|contract|value|[—–]/i.test(text), text);
  }
});

test("the image file is the 1200x630 PNG the tags say", () => {
  const png = readFileSync(new URL("../public/share/blockula.png", import.meta.url));
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [SHARE_IMAGE.width, SHARE_IMAGE.height]);
});
