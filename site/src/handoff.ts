/**
 * Conversion handoff from a readiness report to OpenGrants Agents.
 *
 * grantcheck answers one question: is this organization mechanically ready to submit?
 * Matching opportunities and running a raise is a different question. These helpers
 * keep that split visible — a prefilled email carrying the snapshot, a link to the
 * Agents page, and no pricing, trials, or meeting offers.
 */

import type { Check, Report } from "./report";
import { VERDICT_LABEL } from "./report";

export const AGENTS_EMAIL = "hello@agents.opengrants.io";
export const AGENTS_URL = "https://opengrants.io/agents/";
export const CONSULTANTS_URL = "https://opengrants.io/consultants/";
export const OPENGRANTS_MCP = "https://mcp.opengrants.io/mcp";

export function attentionChecks(report: Report): Check[] {
  return report.checks.filter((c) => c.status === "warn" || (c.status === "fail" && !c.blocking));
}

export function blockingChecks(report: Report): Check[] {
  return report.checks.filter((c) => report.blocking_check_ids.includes(c.id));
}

export function isCurrentlyRevoked(report: Report): boolean {
  return report.blocking_check_ids.includes("auto_revocation");
}

/** Prefill so the visitor can hand the readiness snapshot over in one click. */
export function snapshotMailto(report: Report, canonical: string): string {
  const org = report.organization;
  const name = org?.name ?? `EIN ${report.ein}`;
  const verdict = VERDICT_LABEL[report.readiness] ?? report.readiness;
  const subject = `Readiness snapshot: ${name} (EIN ${report.ein}) — ${verdict}`;
  const lines = [
    `Organization: ${name}`,
    `EIN: ${report.ein}`,
    org?.state ? `State: ${org.state}` : null,
    org?.ntee_code ? `NTEE: ${org.ntee_code}` : null,
    `Verdict: ${verdict} (${report.readiness})`,
    `Report: ${canonical}`,
    "",
    "Please use this readiness snapshot as the starting point.",
  ].filter((line): line is string => line !== null);

  return (
    `mailto:${AGENTS_EMAIL}` +
    `?subject=${encodeURIComponent(subject)}` +
    `&body=${encodeURIComponent(lines.join("\n"))}`
  );
}

export type PortfolioCounts = {
  total: number;
  ready: number;
  attention: number;
  blocked: number;
  not_found: number;
};

export function portfolioCounts(reports: Array<{ report: Report }>): PortfolioCounts {
  const counts: PortfolioCounts = {
    total: reports.length,
    ready: 0,
    attention: 0,
    blocked: 0,
    not_found: 0,
  };
  for (const { report } of reports) {
    if (report.readiness === "ready") counts.ready += 1;
    else if (report.readiness === "attention") counts.attention += 1;
    else if (report.readiness === "blocked") counts.blocked += 1;
    else counts.not_found += 1;
  }
  return counts;
}

export function portfolioSummaryLine(counts: PortfolioCounts): string {
  const parts = [
    `${counts.ready} ready`,
    `${counts.attention} need${counts.attention === 1 ? "s" : ""} attention`,
    `${counts.blocked} blocked`,
  ];
  if (counts.not_found > 0) {
    parts.push(`${counts.not_found} not in the index`);
  }
  return `${counts.total} organization${counts.total === 1 ? "" : "s"}: ${parts.join(" · ")}.`;
}
