/** Autonomous Blockula, Phase 0 (shadow). See README.md and docs/AUTONOMY.md. */
export { AUDIT_GENESIS, AuditLog, canonical, entryHash, parseLog, verifyEntries, verifyLog, type AuditEntry } from "./audit.js";
export { DisagreeError, RpcError, httpRpc, readBalance, type BalanceReading, type BaseRpc } from "./base.js";
export { applyHysteresis, billQueue, computeBudget, hostingMonthly, loadObligations, nextDue, openrouterBudget, parseObligations, rawMode, type Bill, type Budget, type BudgetState, type Mode, type Obligation } from "./budget.js";
export { buildDrafts, type Claim, type Draft } from "./drafts.js";
export { FactChecker, type FactCheckResult } from "./factcheck.js";
export { buildFactPack, httpNode, type FactPack, type NodeClient } from "./facts.js";
export { closerSimilarity, lint, weightedLength, type RuleId, type Violation } from "./linter.js";
export { formatUsd, parseUsd } from "./money.js";
export { markPosted, parseAutonomyConfig, runShadow, type ShadowReport } from "./shadow.js";
export { CODE_PHASE_CEILING, XGuard, initCounters, parseXGuardConfig, type Decision, type RefusalReason } from "./xguard.js";
