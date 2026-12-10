// The share card (lib/share.ts): Open Graph and X `summary_large_image` tags on the wallet's
// pages, read the way a crawler does, from the HTML a plain GET returns. The project site's are in
// site.spec.ts, a node's explorer in node/src/api.rs, the blackjack share page's player card in blackjack.spec.ts.
import { expect, test } from "@playwright/test";

const IMAGE = "https://blockula.app/share/blockula.png";

/** One tag's content, unescaped, or undefined. */
function tag(html: string, attr: "name" | "property", key: string): string | undefined {
  const all = [...html.matchAll(new RegExp(`<meta ${attr}="${key}" content="([^"]*)"`, "g"))];
  expect(all.length, `${key} appears once`).toBeLessThanOrEqual(1);
  return all[0]?.[1]?.replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
}

for (const [path, title, description] of [
  ["/welcome", "Blockula Wallet", "A post-quantum wallet unlocked by your passkey. No seed phrase, just a .boo name."],
  ["/blackjack", "Blackjack · Blockula", "One hand against the dealer, played with FANG. Every card can be checked."],
  ["/privacy", "Privacy Policy · Blockula", "What the Blockula project's site, explorer and wallet keep and send."],
  ["/terms", "Terms of Use · Blockula", "The terms for using Blockula's site, wallet and nodes. For education and research only."],
] as const) {
  test(`${path} carries the share card`, async ({ request }) => {
    const res = await request.get(path);
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(tag(html, "property", "og:title")).toBe(title);
    expect(tag(html, "property", "og:description")).toBe(description);
    expect(tag(html, "property", "og:type")).toBe("website");
    expect(tag(html, "property", "og:site_name")).toBe("Blockula");
    // The e2e build's passkey host is the default one (lib/share-app.ts).
    expect(tag(html, "property", "og:url")).toBe(path === "/welcome" ? "https://testnet.blockula.app" : `https://testnet.blockula.app${path}`);
    expect(tag(html, "property", "og:image")).toBe(IMAGE);
    expect(tag(html, "property", "og:image:width")).toBe("1200");
    expect(tag(html, "property", "og:image:height")).toBe("630");
    expect(tag(html, "property", "og:image:alt")).toContain("Blockula bat");
    expect(tag(html, "name", "twitter:card")).toBe("summary_large_image");
    expect(tag(html, "name", "twitter:site")).toBe("@BlockulaChain");
    expect(tag(html, "name", "twitter:title")).toBe(title);
    expect(tag(html, "name", "twitter:description")).toBe(description);
    expect(tag(html, "name", "twitter:image")).toBe(IMAGE);
    expect(tag(html, "name", "twitter:image:alt")).toContain("Blockula bat");
  });
}
