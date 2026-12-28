import { describe, expect, it } from "vitest";
import { portfolioCounts, portfolioSummaryLine, snapshotMailto } from "../src/handoff";
import type { Report } from "../src/report";
import { HANDOFF } from "../src/report";

const report = {
  schema_version: "1.0",
  ein: "27-1067272",
  queried_at: "2026-09-01T12:00:00+00:00",
  organization: {
    ein: "27-1067272",
    name: "CODE FOR AMERICA LABS INC",
    sort_name: null,
    city: "SAN FRANCISCO",
    state: "CA",
    ntee_code: "W20",
    subsection: "03",
    classification: null,
    foundation_code: null,
    group_exemption: null,
    ruling_date: null,
    uei: null,
  },
  checks: [],
  readiness: "ready",
  blocking_check_ids: [],
  opportunities: null,
  handoff: HANDOFF,
  vintages: [],
  disclosure: "x",
  notes: [],
} as Report;

describe("the readiness snapshot mailto", () => {
  it("carries EIN, name, state, NTEE, and verdict", () => {
    const href = snapshotMailto(report, "https://check.opengrants.io/ein/27-1067272");
    const decoded = decodeURIComponent(href);
    expect(href.startsWith("mailto:hello@agents.opengrants.io?")).toBe(true);
    expect(decoded).toContain("27-1067272");
    expect(decoded).toContain("CODE FOR AMERICA LABS INC");
    expect(decoded).toContain("CA");
    expect(decoded).toContain("W20");
    expect(decoded).toContain("Ready to apply");
  });
});

describe("the portfolio summary", () => {
  it("counts each verdict", () => {
    const counts = portfolioCounts([
      { report: { ...report, readiness: "ready" } },
      { report: { ...report, readiness: "attention" } },
      { report: { ...report, readiness: "blocked" } },
      { report: { ...report, readiness: "not_found" } },
    ]);
    expect(counts).toEqual({
      total: 4,
      ready: 1,
      attention: 1,
      blocked: 1,
      not_found: 1,
    });
    expect(portfolioSummaryLine(counts)).toContain("1 ready");
    expect(portfolioSummaryLine(counts)).toContain("1 needs attention");
    expect(portfolioSummaryLine(counts)).toContain("1 blocked");
  });
});
