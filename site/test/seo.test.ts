/**
 * SEO, error hygiene, and outbound-link rules, through the real Hono app.
 *
 * These are the promises a crawler and a privacy-conscious visitor can check: which URLs
 * are indexable, which status codes a lookup returns, and that outbound OpenGrants links
 * carry no tracking parameters.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { GA_MEASUREMENT_ID } from "../src/analytics";
import { app } from "../src/index";
import {
  clip,
  isIndexableOrg,
  readinessGuideForCheck,
  sectorGrantPage,
  stateGrantPage,
} from "../src/seo";
import { type TestD1, testDb } from "./d1";

let db: TestD1 & D1Database;
const env = () => ({ DB: db }) as never;
const ORIGIN = "http://localhost";

const READY = {
  ein: "271067272",
  name: "CODE FOR AMERICA LABS",
  city: "OAKLAND",
  state: "CA",
  subsection: "03",
  classification: "1000",
  affiliation: "3",
  deductibility: "1",
  foundation: "15",
  organization_form: "1",
  exempt_status: "01",
  tax_period: "202412",
  filing_req_cd: "01",
  ntee_cd: "W20",
  pub78_deductibility_code: "PC",
};

async function get(path: string, bindings: unknown = env()): Promise<Response> {
  return app.request(`${ORIGIN}${path}`, {}, bindings as never);
}

function titleOf(html: string): string {
  return /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "";
}

function descriptionOf(html: string): string {
  return /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? "";
}

beforeEach(async () => {
  db = testDb();
  const cols = Object.keys(READY);
  await db
    .prepare(
      `INSERT INTO organization (${cols.join(",")}, in_bmf, in_pub78) VALUES (${cols
        .map(() => "?")
        .join(",")}, 1, 1)`,
    )
    .bind(...Object.values(READY))
    .run();
  await db
    .prepare("INSERT INTO dataset_vintage (dataset, published, source_url) VALUES (?, ?, ?)")
    .bind("bmf", "2026-08-10", "https://www.irs.gov/")
    .run();
});

describe("indexation hygiene", () => {
  it("keeps a BMF-active report indexable", async () => {
    const html = await (await get("/ein/27-1067272")).text();
    expect(html).not.toContain("noindex");
    expect(html).toContain('"@type":"NGO"');
    expect(html).toContain('"@type":"BreadcrumbList"');
  });

  it("returns 200 and noindex, follow for a missing-from-BMF stub", async () => {
    await db
      .prepare(
        "INSERT INTO organization (ein, name, city, state, in_bmf, in_revocation, revocation_date) VALUES (?, ?, ?, ?, 0, 1, ?)",
      )
      .bind("001037180", "A REVOKED STUB", "WOBURN", "MA", "2017-06-15")
      .run();
    const res = await get("/ein/00-1037180");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('content="noindex, follow"');
    expect(html).toContain("A REVOKED STUB");
  });

  it("returns 404 and noindex, nofollow for a well-formed EIN that is not in the index", async () => {
    const res = await get("/ein/12-3456789");
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).toContain('content="noindex, nofollow"');
  });

  it("returns 404 and noindex, nofollow for an invalid EIN", async () => {
    const res = await get("/ein/not-an-ein");
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).toContain('content="noindex, nofollow"');
    expect(html).toContain("Not a valid EIN");
  });
});

describe("transient lookup errors", () => {
  const broken = {
    DB: {
      prepare() {
        throw new Error("D1 unavailable");
      },
    },
  };

  it("returns 503 with Retry-After and no noindex when D1 fails", async () => {
    const res = await get("/ein/27-1067272", broken);
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("120");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).not.toContain("noindex");
  });

  it("does the same for the JSON API and the sitemap", async () => {
    for (const path of ["/api/check/27-1067272", "/sitemap.xml", "/sitemap-1.xml"]) {
      const res = await get(path, broken);
      expect(res.status, path).toBe(503);
      expect(res.headers.get("Retry-After"), path).toBe("120");
      expect(await res.text(), path).not.toContain("noindex");
    }
  });
});

describe("technical SEO", () => {
  it("permanently redirects /check?ein= to the canonical EIN page", async () => {
    const res = await get("/check?ein=27-1067272");
    expect(res.status).toBe(301);
    expect(res.headers.get("Location")).toBe("/ein/27-1067272");
  });

  it("serves a favicon and an Open Graph image", async () => {
    const icon = await get("/favicon.ico");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("Content-Type")).toContain("image/");
    expect((await icon.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const image = await get("/og.png");
    expect(image.status).toBe(200);
    expect(image.headers.get("Content-Type")).toContain("image/png");
    const html = await (await get("/")).text();
    expect(html).toContain('property="og:image"');
    expect(html).toContain("/og.png");
    expect(html).toContain('rel="icon"');
  });

  it("points the EIN footer JSON API link at the current organization", async () => {
    const html = await (await get("/ein/27-1067272")).text();
    expect(html).toContain('href="/api/check/27-1067272">JSON API</a>');
    await db
      .prepare(
        "INSERT INTO organization (ein, name, in_bmf, in_pub78, subsection, exempt_status, foundation) VALUES (?, ?, 1, 1, '03', '01', '15')",
      )
      .bind("131644147", "ANOTHER ORG")
      .run();
    const other = await (await get("/ein/13-1644147")).text();
    expect(other).toContain('href="/api/check/13-1644147">JSON API</a>');
    expect(other).not.toContain('href="/api/check/27-1067272">JSON API</a>');
  });

  it("uses singular agreement on a one-issue BLOCKED page", async () => {
    await db
      .prepare(
        "INSERT INTO organization (ein, name, in_bmf, in_revocation, revocation_date, subsection, exempt_status) VALUES (?, ?, 1, 1, ?, '03', '01')",
      )
      .bind("530196605", "REVOKED BUT IN BMF", "2017-06-15")
      .run();
    const html = await (await get("/ein/53-0196605")).text();
    expect(html).toContain("has 1 issue that mechanically prevents");
    expect(html).not.toContain("has 1 issue that mechanically prevent ");
  });

  it("shows the live demo city on the homepage", async () => {
    const html = await (await get("/")).text();
    expect(html).toContain("OAKLAND, CA");
    expect(html).not.toContain("SAN FRANCISCO, CA");
  });

  it("keeps titles and descriptions within the usual snippet limits", async () => {
    for (const path of ["/", "/methodology", "/checks/filing_recency", "/ein/27-1067272"]) {
      const html = await (await get(path)).text();
      expect(titleOf(html).length, path).toBeLessThanOrEqual(60);
      expect(descriptionOf(html).length, path).toBeLessThanOrEqual(155);
      expect(html.match(/<h1[\s>]/g)?.length, path).toBe(1);
    }
  });

  it("keeps FAQPage markup on explainers and adds breadcrumbs", async () => {
    const html = await (await get("/checks/auto_revocation")).text();
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).toContain('"@type":"BreadcrumbList"');
  });

  it("keeps WebApplication markup on the homepage", async () => {
    expect(await (await get("/")).text()).toContain('"@type":"WebApplication"');
  });

  it("keeps GA4 and the updated privacy disclosure after the rebase", async () => {
    const home = await (await get("/")).text();
    expect(home).toContain(GA_MEASUREMENT_ID);
    expect(home).toContain("googletagmanager.com/gtag/js");
    const privacy = await (await get("/privacy")).text();
    expect(privacy).toContain("Google Analytics 4");
    expect(privacy).toContain(GA_MEASUREMENT_ID);
    expect(privacy).not.toContain("No analytics and no tracking");
    expect(privacy).not.toContain("no analytics, no tracking");
  });
});

describe("contextual links", () => {
  it("links a READY California org to the state page, grants, and product, with no UTMs", async () => {
    const html = await (await get("/ein/27-1067272")).text();
    expect(html).toContain("https://opengrants.io/grants-in-california/");
    expect(html).toContain("https://opengrants.io/grants/");
    expect(html).toContain("https://opengrants.io/product/");
    expect(html).not.toContain("utm_");
    expect(html).toContain(GA_MEASUREMENT_ID);
  });

  it("sends ATTENTION and BLOCKED orgs to a remediation guide first", async () => {
    await db
      .prepare(
        "INSERT INTO organization (ein, name, state, in_bmf, in_revocation, revocation_date, subsection, exempt_status) VALUES (?, ?, 'NY', 1, 1, ?, '03', '01')",
      )
      .bind("530196605", "REVOKED BUT IN BMF", "2017-06-15")
      .run();
    const html = await (await get("/ein/53-0196605")).text();
    expect(html).toContain('href="/checks/auto_revocation"');
    expect(html).toContain("https://opengrants.io/grants-in-new-york/");
    expect(html).toContain("https://opengrants.io/grants/");
    expect(html).toContain(
      "https://opengrants.io/encyclopedia/readiness/grant-eligibility-explained/",
    );
    expect(html).not.toContain("utm_");
  });

  it("cross-links explainers and OpenGrants without tracking parameters", async () => {
    const html = await (await get("/checks/sam_registration")).text();
    expect(html).toContain('href="/checks/sam_expiration"');
    expect(html).toContain('href="/checks/uei"');
    expect(html).toContain("https://opengrants.io/grants/");
    expect(html).toContain("https://opengrants.io/ai-grant-writing/");
    expect(html).toContain("https://opengrants.io/product/");
    expect(html).toContain(
      "https://opengrants.io/encyclopedia/readiness/sam-gov-and-uei-registration/",
    );
    expect(html).not.toContain("utm_");
  });

  it("links a READY education org in California to the verified state-sector portal", async () => {
    await db
      .prepare("UPDATE organization SET ntee_cd = ? WHERE ein = ?")
      .bind("B20", "271067272")
      .run();
    const html = await (await get("/ein/27-1067272")).text();
    expect(html).toContain("https://opengrants.io/grants-in-california/");
    expect(html).toContain("https://opengrants.io/grants-in-california/education/");
    expect(html).toContain("https://opengrants.io/grants/");
    expect(html).not.toContain("https://opengrants.io/product/");
    expect(html).not.toContain("utm_");
  });

  it("links the homepage developer section to the API docs and MCP server", async () => {
    const html = await (await get("/")).text();
    expect(html).toContain("https://ops.opengrants.io/api-docs");
    expect(html).toContain("https://ops.opengrants.io/api/mcp");
    expect(html).not.toContain("utm_");
  });
});

describe("helpers", () => {
  it("maps a USPS state code to the live OpenGrants slug", () => {
    expect(stateGrantPage("CA")?.href).toBe("https://opengrants.io/grants-in-california/");
    expect(stateGrantPage("NY")?.href).toBe("https://opengrants.io/grants-in-new-york/");
    expect(stateGrantPage("DC")).toBeNull();
  });

  it("maps NTEE groups onto verified sector portals and never invents a 404 combo", () => {
    expect(sectorGrantPage("B20", "CA")?.href).toBe(
      "https://opengrants.io/grants-in-california/education/",
    );
    expect(sectorGrantPage("B20", "AL")?.href).toBe("https://opengrants.io/education/");
    expect(sectorGrantPage("A20", "CA")?.href).toBe(
      "https://opengrants.io/grants-in-california/arts-culture/",
    );
    expect(sectorGrantPage("A20", "AL")).toBeNull();
    expect(sectorGrantPage("K30", "CA")?.href).toBe(
      "https://opengrants.io/grants-in-agriculture/california/",
    );
    expect(sectorGrantPage("K30", "DC")?.href).toBe(
      "https://opengrants.io/grants-in-agriculture/district-of-columbia/",
    );
    expect(sectorGrantPage("K30", null)?.href).toBe("https://opengrants.io/grants-in-agriculture/");
    expect(sectorGrantPage("E22", "CA")?.href).toBe(
      "https://opengrants.io/grants-in-california/healthcare/",
    );
    expect(sectorGrantPage("E22", "AL")?.href).toBe(
      "https://opengrants.io/hospital-grant-funding/",
    );
    expect(sectorGrantPage("P20", "NY")?.href).toBe(
      "https://opengrants.io/grants-in-new-york/social-services/",
    );
    expect(sectorGrantPage("S20", "WY")?.href).toBe("https://opengrants.io/community-building/");
    expect(sectorGrantPage("F20", "CA")?.href).toBe("https://opengrants.io/mental-health/");
    expect(sectorGrantPage("W20", "CA")).toBeNull();
    expect(sectorGrantPage(null, "CA")).toBeNull();
    expect(sectorGrantPage("B20", "CA")?.href).not.toContain("grants-in-education");
  });

  it("maps checks onto verified OpenGrants readiness guides", () => {
    expect(readinessGuideForCheck("sam_registration")?.href).toBe(
      "https://opengrants.io/encyclopedia/readiness/sam-gov-and-uei-registration/",
    );
    expect(readinessGuideForCheck("single_audit")?.href).toBe(
      "https://opengrants.io/encyclopedia/award-management/the-single-audit/",
    );
    expect(readinessGuideForCheck("auto_revocation")?.href).toBe(
      "https://opengrants.io/encyclopedia/readiness/grant-eligibility-explained/",
    );
    expect(readinessGuideForCheck("filing_recency")?.href).toBe(
      "https://opengrants.io/grant-readiness-checklist-sort-it-by-the-clock/",
    );
  });

  it("treats only named BMF rows as indexable", () => {
    expect(isIndexableOrg({ in_bmf: 1, name: "ORG" })).toBe(true);
    expect(isIndexableOrg({ in_bmf: 0, name: "STUB" })).toBe(false);
    expect(isIndexableOrg({ in_bmf: 1, name: "  " })).toBe(false);
  });

  it("clips on a word boundary", () => {
    expect(clip("short", 60)).toBe("short");
    expect(clip("a ".repeat(40), 20).length).toBeLessThanOrEqual(20);
  });
});
