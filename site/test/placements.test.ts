/**
 * House placements, routing, pricing-copy guard, badge indexation, and the
 * opportunity preview fail-closed path.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE, issueLoginToken, redeemLoginToken } from "../src/auth";
import { app } from "../src/index";
import {
  PREVIEW_TIMEOUT_MS,
  parseOpportunities,
  previewOpportunities,
  resetPreviewMemoryCache,
} from "../src/opportunities";
import {
  allPlacementCopy,
  houseCardFor,
  houseCardForReport,
  pickRotated,
  stableHash,
} from "../src/placements";
import type { Report } from "../src/report";
import { type TestD1, testDb } from "./d1";

let db: TestD1 & D1Database;
const env = (extra: Record<string, string> = {}) => ({ DB: db, ...extra }) as never;

const READY = {
  ein: "271067272",
  name: "CODE FOR AMERICA LABS INC",
  city: "SAN FRANCISCO",
  state: "CA",
  subsection: "03",
  classification: "1000",
  affiliation: "3",
  deductibility: "1",
  foundation: "15",
  organization_form: "1",
  exempt_status: "01",
  tax_period: "202512",
  filing_req_cd: "01",
  ntee_cd: "W20",
  pub78_deductibility_code: "PC",
};

const BLOCKED = {
  ...READY,
  ein: "271067273",
  name: "REVOKED EXAMPLE ORG",
};

const ATTENTION = {
  ...READY,
  ein: "271067274",
  name: "UNLISTED PUB78 ORG",
  pub78_deductibility_code: null as string | null,
};

const STUB = {
  ein: "271067275",
  name: "NOT IN BMF ORG",
  city: "SAN FRANCISCO",
  state: "CA",
};

async function insertOrg(
  row: Record<string, string | null>,
  flags: { in_bmf: number; in_pub78: number; in_revocation?: number; revocation_date?: string },
) {
  const cols = Object.keys(row);
  await db
    .prepare(
      `INSERT INTO organization (${cols.join(",")}, in_bmf, in_pub78, in_revocation, revocation_date)
       VALUES (${cols.map(() => "?").join(",")}, ?, ?, ?, ?)`,
    )
    .bind(
      ...Object.values(row),
      flags.in_bmf,
      flags.in_pub78,
      flags.in_revocation ?? 0,
      flags.revocation_date ?? null,
    )
    .run();
}

beforeEach(async () => {
  resetPreviewMemoryCache();
  db = testDb();
  await insertOrg(READY, { in_bmf: 1, in_pub78: 1 });
  await insertOrg(BLOCKED, {
    in_bmf: 1,
    in_pub78: 1,
    in_revocation: 1,
    revocation_date: "2024-05-15",
  });
  await insertOrg({ ...ATTENTION, pub78_deductibility_code: "" }, { in_bmf: 1, in_pub78: 0 });
  await insertOrg(STUB, { in_bmf: 0, in_pub78: 0 });
  await db
    .prepare("INSERT INTO dataset_vintage (dataset, published, source_url) VALUES (?, ?, ?)")
    .bind("bmf", "2026-08-10", "https://www.irs.gov/")
    .run();
  await db
    .prepare("INSERT INTO dataset_vintage (dataset, published, source_url) VALUES (?, ?, ?)")
    .bind("pub78", "2026-08-10", "https://www.irs.gov/")
    .run();
  await db
    .prepare("INSERT INTO dataset_vintage (dataset, published, source_url) VALUES (?, ?, ?)")
    .bind("revocation", "2026-08-10", "https://www.irs.gov/")
    .run();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetPreviewMemoryCache();
});

async function get(path: string, extraEnv: Record<string, string> = {}, session?: string) {
  return app.request(
    `http://localhost${path}`,
    { headers: session ? { Cookie: `${SESSION_COOKIE}=${session}` } : {} },
    env(extraEnv),
  );
}

async function signIn(): Promise<string> {
  const token = await issueLoginToken(db, "ada@example.org", "Ada");
  const result = await redeemLoginToken(db, token);
  if (!result) throw new Error("redeem failed");
  return result.sessionToken;
}

function placementHtml(html: string): string {
  const chunks: string[] = [];
  const patterns = [
    /<aside class="house-card"[\s\S]*?<\/aside>/g,
    /<section class="opp-preview"[\s\S]*?<\/section>/g,
    /<p class="newsletter-strip"[\s\S]*?<\/p>/g,
    /<nav class="network-strip"[\s\S]*?<\/nav>/g,
    /<section class="badge-share"[\s\S]*?<\/section>/g,
  ];
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) chunks.push(match[0]);
  }
  return chunks.join("\n");
}

function expectNoPricing(copy: string, label: string) {
  const lower = copy.toLowerCase();
  expect(copy, label).not.toContain("$");
  expect(lower, label).not.toContain("trial");
  expect(lower, label).not.toContain("promo");
  expect(lower, label).not.toContain("discount");
  expect(lower, label).not.toContain("beta");
}

describe("placement routing", () => {
  it("routes READY EIN pages to search or Agents, stably", () => {
    const a = houseCardFor({
      page: "ein",
      ein: "27-1067272",
      verdict: "ready",
      state: "CA",
      inBmf: true,
    });
    const b = houseCardFor({
      page: "ein",
      ein: "27-1067272",
      verdict: "ready",
      state: "CA",
      inBmf: true,
    });
    expect(a).toEqual(b);
    expect(["search", "agents"]).toContain(a.target);
    expect(a.href).not.toContain("utm_");
  });

  it("routes BLOCKED and not-in-BMF EIN pages to GMS fiscal sponsorship", () => {
    expect(
      houseCardFor({ page: "ein", ein: "27-1067273", verdict: "blocked", inBmf: true }).href,
    ).toBe("https://gms.opengrants.io");
    expect(
      houseCardFor({ page: "ein", ein: "27-1067275", verdict: "ready", inBmf: false }).target,
    ).toBe("gms");
    expect(houseCardFor({ page: "ein_missing", ein: "27-0000001" }).target).toBe("gms");
  });

  it("routes single_audit to GMS and roster pages to funder tools", () => {
    expect(houseCardFor({ page: "check", checkId: "single_audit" }).target).toBe("gms");
    expect(["gms", "whitelabel", "consultants"]).toContain(
      houseCardFor({ page: "roster", path: "/roster" }).target,
    );
    expect(["api", "mcp"]).toContain(houseCardFor({ page: "data", path: "/data" }).target);
    expect(["api", "mcp"]).toContain(
      houseCardFor({ page: "methodology", path: "/methodology" }).target,
    );
  });

  it("hashes the same seed to the same rotation slot", () => {
    expect(stableHash("27-1067272")).toBe(stableHash("27-1067272"));
    expect(pickRotated(["a", "b"], "seed")).toBe(pickRotated(["a", "b"], "seed"));
  });

  it("uses the report verdict when choosing an EIN card", () => {
    const report = {
      ein: "27-1067273",
      readiness: "blocked",
      organization: { state: "CA" },
    } as Report;
    expect(houseCardForReport(report, { inBmf: true }).target).toBe("gms");
  });
});

describe("rendered placements", () => {
  it("shows one labeled house card, newsletter, and network strip on a READY report", async () => {
    const html = await (await get("/ein/27-1067272")).text();
    expect(html).toContain('class="house-card"');
    expect(html.match(/class="house-card"/g)?.length).toBe(1);
    expect(html).toContain("From OpenGrants");
    expect(html).toContain("Funding Friday");
    expect(html).toContain("https://opengrants.io/opengrants-newsletter-signup/");
    expect(html).toContain("OpenGrants network");
    expect(html).toContain("https://ops.opengrants.io/grants");
    expect(html).toContain("https://funders.opengrants.io");
    expect(html).toContain("https://egeriaresearch.org");
    expect(html).not.toContain("https://expertgrants.org");
    expect(html).not.toContain("utm_");
    expect(html).toContain('data-ga-event="house_ad_click"');
    expect(html).toContain("Copy link");
    expect(html).toContain("/badge/27-1067272.svg");
  });

  it("routes a BLOCKED report to GMS and skips the READY badge", async () => {
    const res = await get("/ein/27-1067273");
    const html = await res.text();
    expect(html).toContain("badge blocked");
    expect(html).toContain("https://gms.opengrants.io");
    expect(html).toContain("fiscal sponsor");
    expect(html).not.toContain("Copy link");
    expect(html).not.toContain("/badge/27-1067273.svg");
  });

  it("shows the GMS card on single_audit and a developer card on /data", async () => {
    const audit = await (await get("/checks/single_audit")).text();
    expect(audit).toContain("https://gms.opengrants.io");
    expect(audit).toContain("Funding Friday");
    const data = await (await get("/data")).text();
    expect(
      data.includes("https://ops.opengrants.io/api-docs") ||
        data.includes("https://mcp.opengrants.io/mcp"),
    ).toBe(true);
  });

  it("shows a roster card after sign-in", async () => {
    const session = await signIn();
    const html = await (await get("/roster", {}, session)).text();
    expect(html).toContain('class="house-card"');
    expect(html.match(/class="house-card"/g)?.length).toBe(1);
  });

  it("keeps placement copy free of pricing language", async () => {
    for (const line of allPlacementCopy()) expectNoPricing(line, line);
    for (const path of [
      "/ein/27-1067272",
      "/ein/27-1067273",
      "/ein/27-1067274",
      "/checks/single_audit",
      "/checks/exempt_status",
      "/data",
      "/methodology",
      "/",
    ]) {
      const html = await (await get(path)).text();
      expectNoPricing(placementHtml(html), path);
    }
    const session = await signIn();
    expectNoPricing(placementHtml(await (await get("/roster", {}, session)).text()), "/roster");
    expectNoPricing(placementHtml(await (await get("/bulk", {}, session)).text()), "/bulk");
  });
});

describe("badge routes", () => {
  it("serves a READY badge as noindex SVG and keeps it out of sitemaps", async () => {
    const res = await get("/badge/27-1067272.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("image/svg+xml");
    expect(res.headers.get("X-Robots-Tag")).toContain("noindex");
    const svg = await res.text();
    expect(svg).toContain("27-1067272");
    expect(svg).toContain("2026-08-10");
    expect(svg).toContain("not an eligibility determination");
    expect(svg).not.toContain("googletagmanager");
    expect(svg).not.toContain("gtag(");

    const sitemap = await (await get("/sitemap-static.xml")).text();
    expect(sitemap).not.toContain("/badge/");
  });

  it("does not serve a badge for a BLOCKED organization", async () => {
    expect((await get("/badge/27-1067273.svg")).status).toBe(404);
  });
});

describe("opportunity preview fail-closed", () => {
  it("hides the strip when no API key is bound", async () => {
    const html = await (await get("/ein/27-1067272")).text();
    expect(html).not.toContain('class="opp-preview"');
    expect(html).toContain("CODE FOR AMERICA LABS INC");
  });

  it("hides the strip when the upstream call fails or times out", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    expect(
      await previewOpportunities({
        env: { OPENGRANTS_API_KEY: "k" },
        state: "CA",
        cache: null,
      }),
    ).toEqual([]);

    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
    );
    const started = Date.now();
    expect(
      await previewOpportunities({
        env: { OPENGRANTS_API_KEY: "k" },
        state: "CA",
        cache: null,
      }),
    ).toEqual([]);
    expect(Date.now() - started).toBeLessThan(PREVIEW_TIMEOUT_MS + 500);
  });

  it("renders three cached rows when the API returns grants", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            data: [
              { id: "aaa", title: "Community arts grant", funder_name: "City of Oakland" },
              { id: "bbb", title: "Neighborhood safety grant", funder_name: "Cal OES" },
              { id: "ccc", title: "Library services grant", funder_name: "State Library" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    const rows = await previewOpportunities({
      env: { OPENGRANTS_API_KEY: "k" },
      state: "CA",
      ntee: "A20",
      cache: null,
    });
    expect(rows).toHaveLength(3);
    expect(rows[0]?.href).toBe("https://ops.opengrants.io/grant/aaa");
    expect(parseOpportunities({ grants: [{ id: "zzz", title: "One" }] })[0]?.title).toBe("One");

    const html = await (await get("/ein/27-1067272", { OPENGRANTS_API_KEY: "k" })).text();
    expect(html).toContain('class="opp-preview"');
    expect(html).toContain("Open opportunities in California");
    expect(html).toContain("Community arts grant");
    expect(html).toContain('data-ga-event="opportunity_preview_click"');
    expectNoPricing(placementHtml(html), "preview");
  });
});

describe("non-HTML routes stay snippet-free", () => {
  it("does not load GA or placement script on JSON, robots, sitemaps, llms, CSV, badge, or text errors", async () => {
    const session = await signIn();
    for (const path of [
      "/api/check/27-1067272",
      "/robots.txt",
      "/llms.txt",
      "/sitemap.xml",
      "/sitemap-static.xml",
      "/badge/27-1067272.svg",
    ]) {
      const body = await (await get(path)).text();
      expect(body, path).not.toContain("googletagmanager.com");
      expect(body, path).not.toContain("house_ad_click");
      expect(body, path).not.toContain("data-ga-event");
    }
    const csv = await (await get("/roster/export.csv", {}, session)).text();
    expect(csv).not.toContain("googletagmanager.com");
    const missing = await get("/no-such-page");
    expect(missing.headers.get("Content-Type") ?? "").not.toContain("text/html");
    expect(await missing.text()).not.toContain("gtag(");
  });
});
