// 👻 Where Ghost Mode isn't on, the wallet says so and offers nothing private: no private balance,
// no "Make private", no private send, on a node without /api/ghost and on one that reports
// `active: false`. The rest of the wallet works as before. (The live flow, with real proofs, is
// e2e/ghost.spec.ts on a `blockula dev --ghost` chain.)
//
// GHOST_SHOTS=<dir> also saves a screenshot of the state there.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { GHOST_INACTIVE } from "./mock-node";
import { createWallet, cspViolations, expect, test, watchCsp } from "./helpers";

const OFF = "Private transfers are not yet enabled on this network.";
for (const [what, ghost] of [["a node without /api/ghost", null], ["a node that reports active: false", GHOST_INACTIVE]] as const) {
  test(`${what}: the not-yet-enabled state, and no private controls`, async ({ page, node }) => {
    node.ghost = ghost;
    await watchCsp(page);
    const workers: string[] = [];
    page.on("worker", (w) => workers.push(w.url()));
    await createWallet(page);

    // Home: one balance, the usual buttons, nothing private.
    await expect(page.getByRole("link", { name: "Send", exact: true }).first()).toBeVisible();
    await expect(page.getByTestId("balances")).toHaveCount(0);
    await expect(page.getByTestId("balance-private")).toHaveCount(0);
    await expect(page.getByTestId("ghost-actions")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Make private" })).toHaveCount(0);

    // Send: no Private toggle; the public form is all there.
    await page.getByRole("link", { name: "Send", exact: true }).first().click();
    await expect(page.getByPlaceholder("0.0")).toBeVisible();
    await expect(page.getByTestId("ghost-off")).toHaveText(OFF);
    await expect(page.getByTestId("private-toggle")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Review" })).toBeVisible();

    // Receive: no "Turn on private receiving".
    await page.goto("/receive");
    await page.getByRole("button", { name: "Unlock with passkey" }).click();
    await expect(page.getByTestId("ghost-off")).toHaveText(OFF);
    await expect(page.getByTestId("publish-start")).toHaveCount(0);
    await expect(page.getByTestId("private-receive")).toHaveCount(0);

    // The private page itself: the sentence, and nothing to press.
    await page.goto("/private");
    await page.getByRole("button", { name: "Unlock with passkey" }).click();
    await expect(page.getByTestId("ghost-off")).toHaveText(OFF);
    await expect(page.getByText("Your public FANG works as usual.")).toBeVisible();
    for (const id of ["balances", "shield-amount", "unshield-amount", "ghost-unlock", "ghost-warning"]) await expect(page.getByTestId(id)).toHaveCount(0);
    if (process.env.GHOST_SHOTS && !ghost) {
      mkdirSync(process.env.GHOST_SHOTS, { recursive: true });
      await page.screenshot({ path: join(process.env.GHOST_SHOTS, "6-not-enabled.png"), fullPage: true });
    }

    // The explorer's pool page says the same.
    await page.goto("/ghost");
    await expect(page.getByTestId("ghost-pool-off").getByTestId("ghost-off")).toHaveText(OFF);
    await expect(page.getByTestId("ghost-pool")).toHaveCount(0);

    // No worker was started and no prover fetched for a chain without it.
    expect(workers).toEqual([]);
    expect(await cspViolations(page)).toEqual([]);
  });
}
