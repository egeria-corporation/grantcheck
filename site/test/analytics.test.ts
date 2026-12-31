/**
 * Analytics, pinned to the public copy.
 *
 * The privacy policy now says HTML pages load Google Analytics 4 and that JSON, robots,
 * sitemaps and llms.txt do not. If either half of that drifts, the site is describing a
 * product it no longer has.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { GA_GTAG_SRC, GA_MEASUREMENT_ID } from "../src/analytics";
import { SESSION_COOKIE, issueLoginToken, redeemLoginToken } from "../src/auth";
import { app } from "../src/index";
import { type TestD1, testDb } from "./d1";

let db: TestD1 & D1Database;
const env = () => ({ DB: db }) as never;

const ORG = {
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

beforeEach(async () => {
  db = testDb();
  const cols = Object.keys(ORG);
  await db
    .prepare(
      `INSERT INTO organization (${cols.join(",")}, in_bmf, in_pub78) VALUES (${cols
        .map(() => "?")
        .join(",")}, 1, 1)`,
    )
    .bind(...Object.values(ORG))
    .run();
  await db
    .prepare("INSERT INTO dataset_vintage (dataset, published, source_url) VALUES (?, ?, ?)")
    .bind("bmf", "2026-08-10", "https://www.irs.gov/")
    .run();
});

async function get(path: string, session?: string): Promise<Response> {
  return app.request(
    `http://localhost${path}`,
    { headers: session ? { Cookie: `${SESSION_COOKIE}=${session}` } : {} },
    env(),
  );
}

async function signIn(): Promise<string> {
  const token = await issueLoginToken(db, "ada@example.org", "Ada");
  const result = await redeemLoginToken(db, token);
  if (!result) throw new Error("redeem failed");
  return result.sessionToken;
}

function expectGaSnippet(html: string, path: string): void {
  expect(html, path).toContain(GA_GTAG_SRC);
  expect(html, path).toContain(`gtag('config', '${GA_MEASUREMENT_ID}'`);
  expect(html, path).toContain("https://www.googletagmanager.com/gtag/js");
}

function expectNoGaSnippet(body: string, path: string): void {
  expect(body, path).not.toContain("googletagmanager.com");
  expect(body, path).not.toContain(GA_MEASUREMENT_ID);
  expect(body, path).not.toContain("gtag(");
}

const GA_HOSTS = [
  "https://www.googletagmanager.com",
  "https://www.google-analytics.com",
  "https://*.google-analytics.com",
  "https://*.googletagmanager.com",
];

describe("GA4 on HTML pages", () => {
  it("loads the OpenGrants measurement ID on public HTML pages", async () => {
    for (const path of [
      "/",
      "/privacy",
      "/methodology",
      "/data",
      "/ein/27-1067272",
      "/checks/exempt_status",
      "/join",
      "/search",
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Content-Type"), path).toContain("text/html");
      expectGaSnippet(await res.text(), path);
    }
  });

  it("loads on signed-in HTML pages too", async () => {
    const session = await signIn();
    for (const path of ["/roster", "/bulk", "/account"]) {
      const res = await get(path, session);
      expect(res.status, path).toBe(200);
      expectGaSnippet(await res.text(), path);
    }
  });

  it("loads on an HTML 404 for an unknown EIN", async () => {
    const res = await get("/ein/27-0000001");
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expectGaSnippet(await res.text(), "/ein/27-0000001");
  });
});

describe("GA4 stays off non-HTML responses", () => {
  it("is absent from the JSON API, robots, sitemaps and llms.txt", async () => {
    for (const path of [
      "/api/check/27-1067272",
      "/robots.txt",
      "/llms.txt",
      "/sitemap.xml",
      "/sitemap-static.xml",
      "/badge/27-1067272.svg",
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Content-Type"), path).not.toContain("text/html");
      expectNoGaSnippet(await res.text(), path);
    }
  });

  it("is absent from a CSV export", async () => {
    const session = await signIn();
    const res = await get("/roster/export.csv", session);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
    expectNoGaSnippet(await res.text(), "/roster/export.csv");
  });

  it("loads on the HTML 404 for an invalid EIN", async () => {
    const res = await get("/ein/not-an-ein");
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expectGaSnippet(await res.text(), "/ein/not-an-ein");
  });
});

describe("privacy and related copy", () => {
  it("discloses GA4 on /privacy and drops the old no-analytics promise", async () => {
    const html = await (await get("/privacy")).text();
    expect(html).toContain("Google Analytics 4");
    expect(html).toContain(GA_MEASUREMENT_ID);
    expect(html).toContain("aggregate traffic and usage analytics");
    expect(html).toContain("placement-click");
    expect(html).toContain("Reading a report needs no account");
    expect(html).toContain("do not store a record of which");
    expect(html).toContain("only to send sign-in");
    expect(html).not.toContain("No analytics.");
    expect(html).not.toContain("No Google Analytics");
    expect(html).not.toContain("no analytics, no tracking");
    expect(html).not.toContain("There is no tracking of any kind");
    expect(html).not.toContain("No third-party scripts.");
  });

  it("keeps the sign-in page consistent with the privacy policy", async () => {
    const html = await (await get("/join")).text();
    expect(html).toContain("Google Analytics");
    expect(html).not.toContain("There is no tracking.");
    expect(html).not.toContain("No analytics, no pixels, no third-party scripts");
  });

  it("does not claim the homepage stores nothing", async () => {
    const html = await (await get("/")).text();
    expect(html).not.toContain("nothing stored");
    expect(html).not.toContain("no analytics");
    expect(html).toContain("No account and no");
  });
});

describe("CSP, if a policy is present", () => {
  it("allows the Google Analytics hosts GA4 needs", async () => {
    for (const path of ["/", "/privacy", "/ein/27-1067272", "/api/check/27-1067272"]) {
      const res = await get(path);
      const csp = res.headers.get("Content-Security-Policy");
      if (!csp) continue;
      for (const host of GA_HOSTS) {
        expect(csp, `${path} ${host}`).toContain(host);
      }
    }
  });
});
