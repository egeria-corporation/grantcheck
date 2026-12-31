/**
 * check.opengrants.io — edge-rendered federal grant readiness, one page per EIN.
 *
 * Why edge SSR rather than a static site: see docs/ADR-001.md. Short version, there are
 * ~1.4M 501(c)(3) organizations and Cloudflare Pages allows 20,000 files per deployment on
 * the free plan and 100,000 on paid. Pre-rendering one page per organization exceeds the
 * paid ceiling by an order of magnitude.
 */

import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { FAVICON_ICO, OG_PNG } from "./assets";
import { SESSION_COOKIE, accountForSession } from "./auth";
import { renderBadgeSvg } from "./badge";
import { purgeExpired, runMonitoring } from "./monitor";
import { previewOpportunities } from "./opportunities";
import type { OrgRow, Vintage } from "./report";
import { buildReport, formatEin, normalizeEin } from "./report";
import type { Bindings } from "./routes/account";
import { accountRoutes } from "./routes/account";
import { searchByName } from "./search";
import { INDEXABLE_ORG_SQL, isIndexableOrg } from "./seo";
import { CheckExplainer, Data, Methodology } from "./views/content";
import { Entity, NotFound } from "./views/entity";
import { Landing } from "./views/landing";
import { Privacy } from "./views/privacy";
import { LLMS_TXT, ROBOTS_TXT } from "./views/robots";
import {
  URLS_PER_SITEMAP,
  entitySitemap,
  entitySitemapPath,
  sitemapIndex,
  staticSitemap,
} from "./views/sitemap";

const app = new Hono<{ Bindings: Bindings }>();

function origin(c: { req: { url: string } }): string {
  return new URL(c.req.url).origin;
}

function canonicalUrl(c: { req: { url: string } }, path: string): string {
  return `${origin(c)}${path}`;
}

async function vintages(db: D1Database): Promise<Record<string, Vintage>> {
  const { results } = await db
    .prepare("SELECT dataset, published, source_url FROM dataset_vintage")
    .all<Vintage>();
  return Object.fromEntries((results ?? []).map((v) => [v.dataset, v]));
}

/**
 * Cache keyed on the dataset vintage. A new ingest changes the string and the entire edge
 * cache invalidates in one step — no purge call, no TTL guessing, and no window where two
 * pages disagree about what the data says.
 *
 * The `v` parameter is constructed server-side and never appears in a link, a canonical
 * tag, or the sitemap.
 */
function versionOf(v: Record<string, Vintage>): string {
  return Object.keys(v)
    .sort()
    .map((k) => v[k]?.published ?? "")
    .join(".");
}

/**
 * The newest dataset publication date, which is the last moment anything derived from the
 * index could have changed. Undefined on an empty index, and then no `lastmod` is emitted.
 */
function lastmodOf(v: Record<string, Vintage>): string | undefined {
  return Object.values(v)
    .map((entry) => entry.published)
    .filter(Boolean)
    .sort()
    .at(-1);
}

// Pure IRS-derived pages change monthly at the fastest. Serve stale while revalidating: a
// figure four hours old beats a spinner, and the page states its vintage regardless.
const ENTITY_CACHE = "public, max-age=0, s-maxage=604800, stale-while-revalidate=86400";
const STATIC_CACHE = "public, s-maxage=86400";
const UNAVAILABLE_RETRY_SECONDS = "120";

function unavailable(c: {
  header: (name: string, value: string) => void;
  text: (body: string, status: 503) => Response;
}): Response {
  // Transient lookup failures must not be cached, and must never carry noindex: a crawler
  // that sees noindex on a timeout will drop a URL that is merely briefly unreachable.
  c.header("Cache-Control", "no-store");
  c.header("Retry-After", UNAVAILABLE_RETRY_SECONDS);
  return c.text("The organization index is temporarily unavailable. Please retry shortly.", 503);
}

app.get("/", async (c) => {
  const v = await vintages(c.env.DB).catch(() => ({}) as Record<string, Vintage>);
  const vintage = Object.values(v)[0]?.published;
  const signedIn = Boolean(await accountForSession(c.env.DB, getCookie(c, SESSION_COOKIE)));
  // A signed-in visitor gets a private response, because the header differs. Signed out —
  // which is every crawler and the overwhelming majority of visitors — is cached as before.
  c.header("Cache-Control", signedIn ? "private, no-store" : STATIC_CACHE);
  return c.html(<Landing canonical={canonicalUrl(c, "/")} vintage={vintage} signedIn={signedIn} />);
});

/** The form target. Never renders a result — results live at a shareable URL. */
app.get("/check", (c) => {
  const raw = (c.req.query("ein") ?? "").trim();
  const ein = normalizeEin(raw);
  if (!ein) return c.redirect(`/search?q=${encodeURIComponent(raw)}`, 302);
  return c.redirect(`/ein/${formatEin(ein)}`, 301);
});

/** Unhyphenated and slug variants redirect. Two URLs must never serve one organization. */
app.get("/ein/:ein{[0-9]{9}}", (c) => c.redirect(`/ein/${formatEin(c.req.param("ein"))}`, 301));
app.get("/ein/:ein/:slug", (c) => {
  const ein = normalizeEin(c.req.param("ein"));
  return ein ? c.redirect(`/ein/${formatEin(ein)}`, 301) : c.notFound();
});

app.get("/ein/:ein", async (c) => {
  const raw = c.req.param("ein");
  const ein = normalizeEin(raw);
  const canonical = canonicalUrl(c, `/ein/${ein ? formatEin(ein) : raw}`);
  // Validation before D1 is touched. This is the entire abuse surface of the site.
  if (!ein) {
    c.header("Cache-Control", ENTITY_CACHE);
    return c.html(<NotFound ein={raw} canonical={canonical} invalid />, 404);
  }

  try {
    const v = await vintages(c.env.DB);
    const row = await c.env.DB.prepare("SELECT * FROM organization WHERE ein = ?")
      .bind(ein)
      .first<OrgRow>();

    if (!row) {
      c.header("Cache-Control", ENTITY_CACHE);
      return c.html(<NotFound ein={formatEin(ein)} canonical={canonical} />, 404);
    }

    c.header("Cache-Control", ENTITY_CACHE);
    c.header("X-Index-Vintage", versionOf(v));
    const report = buildReport(row, ein, v, new Date());
    const opportunities =
      report.readiness === "ready"
        ? await previewOpportunities({
            env: c.env,
            state: report.organization?.state,
            ntee: report.organization?.ntee_code,
          })
        : [];
    // Stub pages stay HTTP 200 so a direct EIN lookup still works, but they are not
    // indexable: missing-from-BMF rows render mostly "Not checked".
    return c.html(
      <Entity
        report={report}
        canonical={canonical}
        noindex={!isIndexableOrg(row)}
        inBmf={row.in_bmf === 1}
        opportunities={opportunities}
      />,
    );
  } catch {
    return unavailable(c);
  }
});

/** Same JSON as `grantcheck --format json`. CORS open, no key. */
app.use("/api/*", cors());
app.get("/api/check/:ein", async (c) => {
  const ein = normalizeEin(c.req.param("ein"));
  if (!ein) return c.json({ error: "invalid_ein", message: "Expected nine digits." }, 400);

  try {
    const v = await vintages(c.env.DB);
    const row = await c.env.DB.prepare("SELECT * FROM organization WHERE ein = ?")
      .bind(ein)
      .first<OrgRow>();

    c.header("Cache-Control", ENTITY_CACHE);
    return c.json(buildReport(row ?? null, ein, v, new Date()), row ? 200 : 404);
  } catch {
    return unavailable(c);
  }
});

app.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  c.header("Cache-Control", "public, s-maxage=300");
  const rows = q ? await searchByName(c.env.DB, q) : [];
  // noindex: this exists to find an EIN, not to be a directory.
  return c.html(
    <Data
      title="Search"
      canonical={canonicalUrl(c, "/search")}
      noindex
      heading={q ? `Organizations matching “${q}”` : "Find an EIN"}
      placement={{ page: "other", path: "/search" }}
    >
      {rows.length === 0 ? (
        <p class="prose">
          {q
            ? "No match in the cached index. Try the full legal name as the IRS records it, or enter the EIN directly."
            : "Enter an organization name to find its Employer Identification Number."}
        </p>
      ) : (
        <ul class="plain">
          {rows.map((r) => (
            <li>
              <a href={`/ein/${formatEin(r.ein)}`}>{r.name}</a>{" "}
              <span class="tag">
                {formatEin(r.ein)}
                {r.city ? ` · ${r.city}, ${r.state}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Data>,
  );
});

app.get("/checks/:id", (c) => {
  c.header("Cache-Control", STATIC_CACHE);
  const page = CheckExplainer(c.req.param("id"), canonicalUrl(c, `/checks/${c.req.param("id")}`));
  return page ? c.html(page) : c.notFound();
});

app.get("/privacy", (c) => {
  c.header("Cache-Control", STATIC_CACHE);
  return c.html(<Privacy canonical={canonicalUrl(c, "/privacy")} />);
});

app.get("/methodology", (c) => {
  c.header("Cache-Control", STATIC_CACHE);
  return c.html(<Methodology canonical={canonicalUrl(c, "/methodology")} />);
});

app.get("/data", async (c) => {
  const v = await vintages(c.env.DB).catch(() => ({}) as Record<string, Vintage>);
  c.header("Cache-Control", STATIC_CACHE);
  return c.html(
    <Data
      title="The data"
      canonical={canonicalUrl(c, "/data")}
      heading="What is in the index"
      placement={{ page: "data", path: "/data" }}
    >
      <p class="prose">
        Everything on this site derives from public IRS bulk datasets. Nothing is proprietary,
        nothing is inferred silently, and the whole pipeline is open source.
      </p>
      <table class="checks">
        <thead>
          <tr>
            <th>Dataset</th>
            <th>Published</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {Object.values(v).map((entry) => (
            <tr>
              <td class="label">{entry.dataset}</td>
              <td class="asof">
                <time datetime={entry.published}>{entry.published}</time>
              </td>
              <td>
                <a href={entry.source_url}>{entry.source_url}</a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Data>,
  );
});

/**
 * The sitemap index and its children.
 *
 * Pagination is a **rowid window**, not `LIMIT ... OFFSET`. SQLite implements an offset by
 * stepping over the skipped rows one at a time, so `OFFSET 3200000` reads 3.2M rows to
 * return 50,000 — and D1 bills rows read. One full crawl of 66 pages that way is ~110M row
 * reads and several page-loads that would sit near the query timeout. `rowid > lo AND rowid
 * <= hi` is a b-tree seek followed by a scan of exactly that range, so every page costs the
 * same as the first.
 *
 * It also makes the protocol's ceiling structural rather than something to remember: a
 * window `URLS_PER_SITEMAP` wide can hold at most `URLS_PER_SITEMAP` rows, whatever the data
 * does. The price is that deleted rows leave gaps, so a page can come back short. That is
 * allowed — the limit is a maximum, not a quota — and coverage is unaffected, because every
 * rowid up to the last one falls inside exactly one page.
 */
const SITEMAP_XML = { "Content-Type": "application/xml; charset=utf-8" };

async function occupiedEntitySitemapPages(db: D1Database): Promise<number[]> {
  // One scan of the indexable subset, cached with the rest of the sitemap. Empty rowid
  // windows are dropped here rather than advertised as valid empty urlsets.
  const { results } = await db
    .prepare(
      `SELECT DISTINCT CAST((rowid - 1) / ${URLS_PER_SITEMAP} AS INTEGER) + 1 AS page
       FROM organization
       WHERE ${INDEXABLE_ORG_SQL}
       ORDER BY page`,
    )
    .all<{ page: number }>();
  return (results ?? []).map((row) => Number(row.page)).filter((page) => page >= 1);
}

app.get("/sitemap.xml", async (c) => {
  try {
    const [v, pages] = await Promise.all([
      vintages(c.env.DB),
      occupiedEntitySitemapPages(c.env.DB),
    ]);
    c.header("Cache-Control", ENTITY_CACHE);
    c.header("X-Index-Vintage", versionOf(v));
    return c.body(sitemapIndex(origin(c), pages, lastmodOf(v)), 200, SITEMAP_XML);
  } catch {
    return unavailable(c);
  }
});

app.get("/sitemap-static.xml", async (c) => {
  try {
    const v = await vintages(c.env.DB);
    c.header("Cache-Control", ENTITY_CACHE);
    c.header("X-Index-Vintage", versionOf(v));
    return c.body(staticSitemap(origin(c), lastmodOf(v)), 200, SITEMAP_XML);
  } catch {
    return unavailable(c);
  }
});

// A whole-segment pattern, because Hono only matches a parameter against an entire path
// segment — `/sitemap-:page{[0-9]+}.xml` registers without complaint and then matches
// nothing, which is the kind of silence a 404 test is for.
app.get("/:file{sitemap-[0-9]+\\.xml}", async (c) => {
  const file = c.req.param("file");
  const page = Number(file.slice("sitemap-".length, -".xml".length));
  // One URL per sitemap, for the same reason one URL per organization: /sitemap-01.xml and
  // /sitemap-1.xml must not both be a way to fetch page one.
  if (entitySitemapPath(page) !== `/${file}`) return c.notFound();

  try {
    const [v, pages] = await Promise.all([
      vintages(c.env.DB),
      occupiedEntitySitemapPages(c.env.DB),
    ]);
    // Empty windows and pages past the last occupied one 404, so a crawler that keeps
    // incrementing does not collect an endless run of empty but perfectly valid sitemaps.
    if (page < 1 || !pages.includes(page)) return c.notFound();

    const { results } = await c.env.DB.prepare(
      `SELECT ein FROM organization
       WHERE rowid > ? AND rowid <= ? AND ${INDEXABLE_ORG_SQL}
       ORDER BY rowid`,
    )
      .bind((page - 1) * URLS_PER_SITEMAP, page * URLS_PER_SITEMAP)
      .all<{ ein: string }>();

    const eins = (results ?? []).map((r) => r.ein);
    if (eins.length === 0) return c.notFound();

    c.header("Cache-Control", ENTITY_CACHE);
    c.header("X-Index-Vintage", versionOf(v));
    return c.body(entitySitemap(origin(c), eins, lastmodOf(v)), 200, SITEMAP_XML);
  } catch {
    return unavailable(c);
  }
});

app.get("/badge/:file", async (c) => {
  const file = c.req.param("file");
  const wantsSvg = file.endsWith(".svg");
  const raw = wantsSvg ? file.slice(0, -4) : file;
  const ein = normalizeEin(raw);
  if (!ein) return c.notFound();
  const canonicalFile = `${formatEin(ein)}.svg`;
  if (!wantsSvg || file !== canonicalFile) {
    return c.redirect(`/badge/${canonicalFile}`, 301);
  }
  try {
    const v = await vintages(c.env.DB);
    const row = await c.env.DB.prepare("SELECT * FROM organization WHERE ein = ?")
      .bind(ein)
      .first<OrgRow>();
    if (!row) return c.notFound();
    const report = buildReport(row, ein, v, new Date());
    if (report.readiness !== "ready") return c.notFound();
    c.header("Cache-Control", ENTITY_CACHE);
    c.header("X-Index-Vintage", versionOf(v));
    c.header("X-Robots-Tag", "noindex, nofollow");
    return c.body(renderBadgeSvg(report), 200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
    });
  } catch {
    return unavailable(c);
  }
});

app.get("/robots.txt", (c) => c.text(ROBOTS_TXT, 200, { "Content-Type": "text/plain" }));
app.get("/llms.txt", (c) => c.text(LLMS_TXT, 200, { "Content-Type": "text/plain; charset=utf-8" }));
app.get("/favicon.ico", (c) =>
  c.body(FAVICON_ICO, 200, {
    "Content-Type": "image/x-icon",
    "Cache-Control": STATIC_CACHE,
  }),
);
app.get("/og.png", (c) =>
  c.body(OG_PNG, 200, {
    "Content-Type": "image/png",
    "Cache-Control": STATIC_CACHE,
  }),
);

// Everything that needs a session. Mounted at the root rather than under a prefix because
// /join and /roster are addresses people type; the file boundary is what keeps the gate
// legible, not the URL shape. Mounted last so nothing it registers can shadow or re-wrap a
// public route.
app.route("/", accountRoutes);

app.notFound((c) => c.text("Not found", 404));

app.onError((_err, c) => unavailable(c));

// Named, so tests can drive `app.request(...)` directly. The default export has to be the
// Worker handler object rather than the app itself, because a cron trigger needs a
// `scheduled` sibling to `fetch`.
export { app };

export default {
  fetch: app.fetch,
  /**
   * Monthly monitoring. Fires after the ingest has had time to land, re-checks every saved
   * organization, and emails only the accounts whose verdicts actually moved.
   */
  async scheduled(_event: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(
      // Purge first, so a run that fails partway through has still dropped the dead
      // credentials. Retention is a promise; monitoring is a feature.
      purgeExpired(env).then(() => runMonitoring(env)),
    );
  },
};
