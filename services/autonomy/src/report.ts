/** The shadow report as markdown, for the owner to read. */
import type { ShadowReport } from "./shadow.js";

const cell = (s: string | number | null) => String(s ?? "").replace(/\|/g, "\\|");
const table = (head: string[], rows: (string | number | null)[][]) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");

const ACTION: Record<string, string> = { would_pay: "would pay", unfunded: "unfunded", shed: "not paid in this mode", held: "held", no_charge: "no charge" };

export function renderReport(r: ShadowReport): string {
  const out: string[] = [];
  out.push(`# Autonomy shadow report`, "", `Run at ${r.at}. Phase 0 (shadow).`, "", "**Nothing was paid, posted, signed or sent.** This run only read: the treasury's USDC balance on Base, a Blockula node's `/api`, and files in the repository.", "");

  out.push("## Treasury and runway", "");
  if (r.balance === null || r.budget === null) {
    out.push(`The balance was not read, so no runway was computed: ${r.balanceError ?? "unknown reason"}.`, "");
  } else {
    const b = r.budget;
    out.push(
      table(
        ["", ""],
        [
          ["Treasury USDC on Base", `${r.balance.usdc} (block ${r.balance.block}, agreed by ${r.balance.endpoints.join(" and ")})`],
          ["Hosting a month (H)", `${b.hostingMonthlyUsd} USD`],
          ["Cover (C = B / H)", `${b.coverMonths} months`],
          ["Mode", b.mode === b.rawMode ? b.mode : `${b.mode} (the balance alone gives ${b.rawMode})`],
          ["Waiting to improve", b.pending === null ? "nothing" : `${b.pending.mode} since ${b.pending.since}, applies at ${b.pending.appliesAt} if it holds`],
          ["YELLOW from", `${b.yellowAtUsd} USDC`],
          ["GREEN from", `${b.greenAtUsd} USDC`],
          ["OpenRouter budget a month", `${b.openrouter.monthlyUsd} USD (target ${b.openrouter.targetUsd}, cap ${b.openrouter.capUsd}, surplus above one month ${b.openrouter.surplusUsd})`],
          ["Paid by this run", `${b.paidUsd} USD`],
        ],
      ),
      "",
      "Hosting-only mode: the engine does not wait for the GREEN reserve, and the OpenRouter budget is 0 below one month of hosting cover.",
      "",
      "### What it would pay, in order",
      "",
      table(
        ["#", "Tier", "Service", "USD", "Due", "Would pay on", "Outcome", "Why"],
        b.bills.map((x, i) => [i + 1, x.tier, x.service, x.amountUsd, x.due ?? "", x.payOn ?? "", ACTION[x.action] ?? x.action, x.reason]),
      ),
      "",
      `Would pay ${b.wouldPayUsd} USD in all and hold ${b.heldUsd}. Paid: ${b.paidUsd}. A bill would be paid 7 days before it is due. Due days for the Fly and Porkbun bills are assumptions until an invoice says otherwise.`,
      "",
    );
  }

  out.push("## Draft posts", "");
  out.push(`${r.drafts.length} drafts: ${r.draftsPassing} passing, ${r.draftsFailing} failing. None was posted. To post one by hand and record its closer: \`npm run mark-posted -w @blockula/autonomy -- <draft id>\`.`, "");
  if (r.factPack.errors.length > 0) out.push("Facts that couldn't be read:", "", ...r.factPack.errors.map((e) => `- ${e}`), "");
  if (r.factPack.chain !== null) out.push(`Fact pack from ${r.factPack.chain.node} at height ${r.factPack.chain.height} (${r.factPack.chain.chainId}).`, "");
  for (const d of r.drafts) {
    out.push(`### ${d.id}: ${d.passes ? "passes" : "fails"}`, "", ...d.text.split("\n").map((l) => `> ${l}`), "", `- Length: ${d.weightedLength} of 280`);
    out.push(`- Linter: ${d.lint.length === 0 ? "clean" : d.lint.map((v) => `\`${v.rule}\` (${v.message})`).join("; ")}`);
    out.push(`- Fact check: ${d.factCheck.ok ? "every claim matched" : d.factCheck.failures.join("; ")}`);
    for (const c of d.claims) {
      const checked = d.factCheck.claims.find((x) => x.claim === c.id);
      const source = c.source.kind === "chain" ? `${c.source.endpoint} at ${c.source.path}` : `${c.source.file} (${c.source.what})`;
      out.push(`  - \`${c.id}\`: "${c.span}" from ${source}; read back ${checked === undefined || checked.got.length === 0 ? "nothing" : checked.got.map(String).join(" and ")}`);
    }
    if (d.factCheck.heights.length > 0) out.push(`  - node heights: ${d.factCheck.heights.map((h) => `${h.node} ${h.height ?? "unread"}`).join(", ")}`);
    out.push(`- X guard: refused (${d.xGuard.reason})`, "");
  }

  out.push("## X guard", "");
  out.push(`Phase ${r.xGuard.phase ?? "unknown"}. ${r.xGuard.decisions.every((d) => !d.allowed) ? "Every call is refused" : "Some calls would be allowed"}: ${r.xGuard.decisions.map((d) => `${d.kind} (${d.reason})`).join(", ")}. No X credential was loaded and nothing was sent to X.`, "");
  if (r.xGuard.caps !== null) out.push(table(["Cap", "Value"], Object.entries(r.xGuard.caps)), "");

  out.push("## Audit log", "", `${r.audit.entries} entries in \`${r.audit.path}\`, head \`${r.audit.head}\`. Check it with \`npm run verify-log -w @blockula/autonomy\`.`, "");
  return out.join("\n");
}
