# check.opengrants.io

The hosted companion to [grantcheck](../README.md). One permanent, citable page per
organization, rendered at the edge from D1.

Same rules, same data, same code path as the CLI — `site/src/report.ts` reimplements the
eleven checks because the edge cannot run Python, and `test/parity.test.ts` asserts its
output is byte-identical to `grantcheck --format json`. When the two disagree, CI fails.

Why edge SSR rather than a static build: [ADR-001](docs/ADR-001-edge-ssr.md).

## What is open and what is not

Open to everyone, no account, fully crawlable:

- `/ein/:ein` — the report page for one organization
- `/api/check/:ein` — the same report as JSON, CORS open, no key. `opportunities` stays
  null unless enrichment ran; a `handoff` object points at the OpenGrants MCP server and
  `hello@agents.opengrants.io` for the question this report does not answer.
- `/checks/:id`, `/methodology`, `/data`, `/privacy`, `/llms.txt`
- `/badge/:ein.svg` — a small READY-only readiness badge. `noindex`, omitted from sitemaps.
- `/sitemap.xml` — a sitemap index over `/sitemap-static.xml` and the occupied
  `/sitemap-N.xml` pages, paginated at 50,000 rowids and generated from D1 on request.
  Empty child sitemaps are omitted, and only BMF-active organizations with a name are
  listed. Missing-from-BMF stub pages stay reachable at `/ein/:ein` but are `noindex`.

Behind a sign-in:

- `/roster` — saved organizations, re-checked monthly
- `/bulk` — up to 200 EINs in one pass
- `/roster/export.csv`
- `/account`

The split is deliberate and narrow: **signing in must never be the price of an answer.** A
page a crawler cannot read is a page no model can cite, which is the entire reason this site
exists. What is gated is only what has to remember something between visits. See D-004 in
`_shared/DECISIONS.md`, including the privacy exception a saved roster creates and the limits
placed on it.

Sign-in is a magic link. There are no passwords, the database stores a SHA-256 of each token
and never the token itself, and links are single-use with a fifteen-minute expiry.

## Development

```bash
pnpm install
```

Create the local database and fill it with real organizations:

```bash
pnpm run db:seed:local
```

```bash
python scripts/seed_from_index.py && npx wrangler d1 execute grantcheck --local --file=./seed.sql
```

The seed script needs `zstandard`, which the library's own virtualenv already has — run it
with `../.venv/Scripts/python.exe` (Windows) or `../.venv/bin/python` if it is not on your
path. It samples a few thousand organizations from the published index and pins the EINs the
docs and demos reference, so a seeded site never 404s on its own examples.

```bash
pnpm dev
```

With no mail provider configured, sign-in links are printed to the dev server's output
instead of being sent. Copy the link from the log to complete a sign-in locally.

## Gates

```bash
pnpm run check && pnpm test
```

`check` is biome plus `tsc --noEmit`; `test` runs the parity suite and the account tests. The
account tests run against real SQLite through a small D1 adapter (`test/d1.ts`) rather than a
mock, so constraints, joins and scoping are exercised for real.

## Deploying

1. **Schema and data.**

   ```bash
   npx wrangler d1 execute grantcheck --remote --file=./schema.sql
   ```

   Then load the organization data. Confirm the current D1 size limit against the index's row
   count first — at the time of writing that is 3.27M organizations, and if it does not fit,
   the fallback is sharding by EIN prefix across several databases with the query layer
   routing between them.

   The monthly ingest workflow rebuilds D1 from the published R2 index. If the site is
   serving an older vintage than `https://index.check.opengrants.io/manifest.json`, catch
   it up **after this change is on `main`**, without waiting for the next scheduled run:

   ```bash
   # Preferred: GitHub → Actions → Monthly index build → Run workflow.
   # Leave vintage blank to use the current month.

   # Or, from a checkout with CLOUDFLARE_API_TOKEN set and site dependencies installed:
   uv run python site/scripts/build_d1_import.py --out /tmp/d1load
   uv run python site/scripts/apply_d1_import.py --dir /tmp/d1load --remote
   ```

   The apply script clears `organization.vintage`, retries transient Wrangler/D1 errors,
   writes `dataset_vintage` last, and fails unless those dates and the organization count
   match the published manifest. Clearing the stamp first is what lets a same-vintage
   rebuild drop organizations the IRS has removed. Do not treat a green ingest run as
   success unless that verification step passed.

2. **Custom domain.** `check.opengrants.io` is declared in `wrangler.jsonc` and must also be
   bound in the Cloudflare dashboard.

3. **Mail.** Set both, or sign-in links are logged and never delivered:

   ```bash
   npx wrangler secret put RESEND_API_KEY
   ```

   ```bash
   npx wrangler secret put MAIL_FROM
   ```

   Cloudflare Email Routing only receives mail, so it cannot be used for this. Any provider
   works — `src/mailer.ts` is a two-method interface and Resend is one `fetch`.

4. **Opportunity preview (optional).** READY EIN pages can show three live open
   opportunities for the organization's state. The Worker calls
   `GET https://ops.opengrants.io/functions/v1/grants-api` with a Bearer key. Set the
   secret; do not commit it:

   ```bash
   npx wrangler secret put OPENGRANTS_API_KEY
   ```

   Without the key, or on timeout, error, or an empty result, the strip is omitted and
   the readiness report still renders. Results are cached by state and NTEE sector for
   12 hours.

5. **Deploy.**

   ```bash
   pnpm run deploy
   ```

Monitoring runs from a cron trigger on the 19th at 14:00 UTC, the day after the monthly
ingest. It re-checks every saved organization and emails only the accounts whose
verdicts actually changed — a month in which nothing moves sends nothing at all.

## Privacy

The policy is served at `/privacy` and its contact details live in one constant,
`PRIVACY_CONTACT` in `src/views/privacy.tsx`. Both are filled in and live:
`support@opengrants.io` (which is also the Reply-To on outbound mail) and the Folsom postal
address the CCPA requires.

The policy makes specific claims — Google Analytics 4 for aggregate traffic, a session
cookie after sign-in, analytics cookies from Google, three service providers, no sale or
sharing for advertising, no request logs, and no record of EIN lookups stored on our side.
Each is true of the code today and each is checkable.
**Re-read it against the code before adding any dependency that talks to a third party**, and
before turning invocation logging back on in `wrangler.jsonc`. A policy that describes a
product you no longer have is worse than none.

