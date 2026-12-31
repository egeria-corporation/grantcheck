/**
 * The entity page. One permanent, citable URL per organization.
 *
 * Three constraints shape it, all from the hosted build prompt:
 *
 * 1. **Every fact is in the initial HTML.** No client-side fetching for anything primary.
 *    `curl` the page with JavaScript never executed and the complete answer must be there.
 *    That is the whole reason this site is edge-SSR rather than a static shell.
 * 2. **It opens with one self-contained paragraph** stating the conclusion, the reason, and
 *    the vintage — written so a language model can lift it whole and still be correct and
 *    attributable.
 * 3. **`schema.org` NGO with `taxID`.** That property is what makes the page
 *    machine-joinable, and it is the single most valuable line of markup here.
 */

import type { FC } from "hono/jsx";
import { AGENTS_EMAIL, AGENTS_URL, isCurrentlyRevoked, snapshotMailto } from "../handoff";
import type { OpportunityPreview } from "../opportunities";
import { houseCardFor, houseCardForReport } from "../placements";
import type { Check, Report } from "../report";
import { DATASET_NAMES, VERDICT_LABEL } from "../report";
import {
  DESCRIPTION_MAX,
  TITLE_MAX,
  breadcrumbList,
  clip,
  originOf,
  readinessGuideForCheck,
  remediationCheckId,
  sectorGrantPage,
  stateGrantPage,
} from "../seo";
import { Disclosure, Page } from "./layout";
import { BadgeShare, HouseSponsor, NewsletterStrip, OpportunityPreviewStrip } from "./placements";

const GROUPS: Array<[string, string]> = [
  ["tax_exemption", "Tax exemption"],
  ["filing_health", "Filing health"],
  ["federal_registration", "Federal registration"],
  ["audit_posture", "Audit posture"],
];

const STATUS_WORD: Record<string, string> = {
  pass: "OK",
  warn: "Attention",
  fail: "Problem",
  unknown: "Not checked",
  not_applicable: "Not applicable",
};

/**
 * The quotable paragraph. A model that lifts this sentence has the organization, the
 * conclusion, the reason, and the date — everything needed to cite it correctly.
 */
function summary(report: Report): string {
  const org = report.organization;
  const name = org?.name ?? `EIN ${report.ein}`;
  const asOf = report.vintages[0]?.published ?? "the dates shown";

  if (report.readiness === "blocked") {
    const blocking = report.checks
      .filter((c) => report.blocking_check_ids.includes(c.id))
      .map((c) => c.label.toLowerCase());
    const issueWord = blocking.length === 1 ? "issue" : "issues";
    const verb = blocking.length === 1 ? "prevents" : "prevent";
    return `As of ${asOf}, ${name} (EIN ${report.ein}) has ${blocking.length} ${issueWord} that mechanically ${verb} a federal grant application from being submitted: ${blocking.join(
      ", ",
    )}. This is derived from public IRS data and is not an eligibility determination.`;
  }

  const attention = report.checks.filter(
    (c) => c.status === "warn" || (c.status === "fail" && !c.blocking),
  );
  if (attention.length > 0) {
    return `As of ${asOf}, ${name} (EIN ${report.ein}) shows nothing that mechanically blocks a federal grant application, but ${attention.length} item${
      attention.length === 1 ? " needs" : "s need"
    } attention: ${attention.map((c) => c.label.toLowerCase()).join(", ")}. This is derived from public IRS data and is not an eligibility determination.`;
  }

  return `As of ${asOf}, ${name} (EIN ${report.ein}) shows no mechanical barrier to submitting a federal grant application: it is recognized under section 501(c)(3), has no automatic revocation on record, and is current on its annual filings. This is derived from public IRS data and is not an eligibility determination.`;
}

function jsonLd(report: Report, canonical: string) {
  const org = report.organization;
  if (!org) return undefined;
  const sameAs = [
    `https://apps.irs.gov/app/eos/detailsPage?ein=${report.ein.replace("-", "")}`,
    `https://projects.propublica.org/nonprofits/organizations/${report.ein.replace("-", "")}`,
  ];
  return {
    "@context": "https://schema.org",
    "@type": "NGO",
    name: org.name,
    ...(org.sort_name ? { alternateName: org.sort_name } : {}),
    // The property that makes this page machine-joinable to every other dataset keyed on
    // EIN. The most valuable line of markup on the site.
    taxID: report.ein,
    ...(org.uei ? { identifier: org.uei } : {}),
    ...(org.subsection === "03" ? { nonprofitStatus: "NonprofitType501c3" } : {}),
    address: {
      "@type": "PostalAddress",
      // Labelled as the IRS mailing address in the visible text too. It is a mailing
      // address, not a location — an organization operating in Ohio can carry a Delaware
      // registered-agent address here.
      ...(org.city ? { addressLocality: org.city } : {}),
      ...(org.state ? { addressRegion: org.state } : {}),
      addressCountry: "US",
    },
    url: canonical,
    sameAs,
  };
}

const StatusCell: FC<{ check: Check }> = ({ check }) => (
  <td class="status">
    <span class={`dot ${check.status}`} aria-hidden="true" />
    <span class="tag">{STATUS_WORD[check.status] ?? check.status}</span>
  </td>
);

function nextSteps(report: Report) {
  const org = report.organization;
  const state = stateGrantPage(org?.state);
  const sector = sectorGrantPage(org?.ntee_code, org?.state);
  const links: Array<{ href: string; label: string }> = [];

  if (report.readiness === "ready") {
    if (state) {
      links.push({
        href: state.href,
        label: `Browse grants available in ${state.name}`,
      });
    }
    if (sector) links.push(sector);
    links.push({
      href: "https://opengrants.io/grants/",
      label: "Search open grants on OpenGrants",
    });
    if (!sector) {
      links.push({
        href: "https://opengrants.io/product/",
        label: "See how OpenGrants organizes grant search",
      });
    }
  } else {
    const checkId = remediationCheckId(report);
    if (checkId) {
      const check = report.checks.find((c) => c.id === checkId);
      links.push({
        href: `/checks/${checkId}`,
        label: check ? `Read what ${check.label.toLowerCase()} means` : "Read the related check",
      });
    }
    const guide = readinessGuideForCheck(checkId);
    if (guide) links.push(guide);
    if (state) {
      links.push({
        href: state.href,
        label: `Browse grants available in ${state.name}`,
      });
    } else if (sector) {
      links.push(sector);
    }
    links.push({
      href: "https://opengrants.io/grants/",
      label: "Search open grants on OpenGrants",
    });
  }

  return links.slice(0, 4);
}

export const Entity: FC<{
  report: Report;
  canonical: string;
  noindex?: boolean;
  inBmf?: boolean;
  opportunities?: OpportunityPreview[];
}> = ({ report, canonical, noindex, inBmf = true, opportunities = [] }) => {
  const org = report.organization;
  const name = org?.name ?? `EIN ${report.ein}`;
  const where = [org?.city, org?.state].filter(Boolean).join(", ");
  const lede = summary(report);
  const origin = originOf(canonical);
  const related = nextSteps(report);
  const card = houseCardForReport(report, { inBmf, canonicalPath: `/ein/${report.ein}` });

  return (
    <Page
      title={clip(`${name} — EIN ${report.ein}`, TITLE_MAX)}
      description={clip(lede, DESCRIPTION_MAX)}
      canonical={canonical}
      noindex={noindex}
      jsonApiHref={`/api/check/${report.ein}`}
      wide
      jsonLd={[
        jsonLd(report, canonical),
        breadcrumbList(origin, [
          { name: "grantcheck", path: "/" },
          { name: `EIN ${report.ein}`, path: `/ein/${report.ein}` },
        ]),
      ].filter(Boolean)}
    >
      <h1 style="margin-top:40px">{name}</h1>
      <p class="identity">
        <span class="ein">EIN {report.ein}</span>
        {where ? ` · ${where}` : ""}
        {org?.ntee_code ? ` · NTEE ${org.ntee_code}` : ""}
        {org?.subsection === "03" ? " · 501(c)(3)" : ""}
      </p>

      <div class="verdict">
        <span class={`badge ${report.readiness}`}>{VERDICT_LABEL[report.readiness]}</span>
      </div>

      {/* The self-contained, quotable paragraph. */}
      <p class="lede prose">{lede}</p>

      <div class="page-rail">
        <div>
          {GROUPS.map(([group, title]) => {
            const members = report.checks.filter((c) => c.group === group);
            if (members.length === 0) return null;
            return (
              <>
                <h2>{title}</h2>
                <table class="checks">
                  <thead>
                    <tr>
                      {/* The cell text already says OK / Attention / Problem, so a visible
                      header here only collides with the next column. */}
                      <th class="status">
                        <span class="sr">Status</span>
                      </th>
                      <th>Check</th>
                      <th>Finding</th>
                      <th>As of</th>
                    </tr>
                  </thead>
                  <tbody>
                    {members.map((check) => (
                      <tr>
                        <StatusCell check={check} />
                        <td class="label">
                          <a href={`/checks/${check.id}`}>{check.label}</a>
                        </td>
                        <td>
                          {check.value ?? ""}
                          {check.status === "warn" || check.status === "fail" ? (
                            <p class="detail">{check.detail}</p>
                          ) : null}
                        </td>
                        <td class="asof">
                          {check.vintage ? (
                            <time datetime={check.vintage.published}>
                              {check.vintage.published}
                            </time>
                          ) : (
                            ""
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            );
          })}

          {report.notes.length > 0 ? (
            <div class="note">
              {report.notes.map((n) => (
                <p style="margin:0">{n}</p>
              ))}
            </div>
          ) : null}
        </div>
        <HouseSponsor card={card} verdict={report.readiness} />
      </div>

      {report.readiness === "ready" ? (
        <OpportunityPreviewStrip
          state={org?.state}
          rows={opportunities}
          verdict={report.readiness}
        />
      ) : null}

      {report.readiness === "ready" ? <BadgeShare ein={report.ein} origin={origin} /> : null}

      <WhereToGoNext report={report} canonical={canonical} related={related} />

      <p class="sources">
        {org?.city ? (
          <>
            Address shown is the IRS mailing address on file, which is not necessarily where the
            organization operates.{" "}
          </>
        ) : null}
        Derived from{" "}
        {report.vintages.map((v, i) => (
          <>
            {i > 0 ? "; " : ""}
            {v.source_url ? (
              <a href={v.source_url}>{DATASET_NAMES[v.dataset] ?? v.dataset}</a>
            ) : (
              (DATASET_NAMES[v.dataset] ?? v.dataset)
            )}{" "}
            published <time datetime={v.published}>{v.published}</time>
          </>
        ))}
        . <a href={`/api/check/${report.ein}`}>This report as JSON</a>.
      </p>

      <NewsletterStrip verdict={report.readiness} />

      <Disclosure />
    </Page>
  );
};

/**
 * One next-steps section. PR #3's portal, sector, check, and readiness-guide links stay
 * intact; the Agents handoff is a short verdict-specific note plus one mailto, so the
 * page does not grow a second competing block.
 */
const WhereToGoNext: FC<{
  report: Report;
  canonical: string;
  related: Array<{ href: string; label: string }>;
}> = ({ report, canonical, related }) => {
  if (report.readiness === "not_found" && related.length === 0) return null;
  const mailto = snapshotMailto(report, canonical);
  const emailLink = <a href={mailto}>{AGENTS_EMAIL}</a>;
  const agentsLink = <a href={AGENTS_URL}>OpenGrants Agents</a>;
  const revoked = isCurrentlyRevoked(report);

  return (
    <section class="related prose">
      <h2>Where to go next</h2>
      {report.readiness === "ready" ? (
        <p>
          Nothing mechanical blocks a federal grant application. Email this readiness snapshot to{" "}
          {emailLink} to start matching opportunities with {agentsLink}.
        </p>
      ) : null}
      {report.readiness === "attention" ? (
        <p>
          To have the Compliance & Stewardship and Strategy desks at {agentsLink} review these
          readiness gaps, email the snapshot to {emailLink}.
        </p>
      ) : null}
      {report.readiness === "blocked" && revoked ? (
        <p>
          The exemption is currently revoked. Reinstatement is by Form 1023 or Form 1023-EZ.
          Retroactive reinstatement has deadlines — see IRS Revenue Procedure 2014-11. Filing the
          missing returns is the immediate action either way. After reinstatement, you can email
          this snapshot to {emailLink} to plan a return to funding.
        </p>
      ) : null}
      {report.readiness === "blocked" && !revoked ? (
        <p>
          After the mechanical issue is resolved, you can email this snapshot to {emailLink} to plan
          a return to funding.
        </p>
      ) : null}
      {related.length > 0 ? (
        <ul>
          {related.map((link) => (
            <li>
              <a href={link.href}>{link.label}</a>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
};

export const NotFound: FC<{ ein: string; canonical: string; invalid?: boolean }> = ({
  ein,
  canonical,
  invalid,
}) => {
  const card = houseCardFor({
    page: "ein_missing",
    ein,
    verdict: "not_found",
    inBmf: false,
  });
  return (
    <Page
      title={clip(
        invalid ? "Not a valid EIN — grantcheck" : `EIN ${ein} is not in the index — grantcheck`,
        TITLE_MAX,
      )}
      description={clip(
        invalid
          ? "That value is not a nine-digit Employer Identification Number."
          : `No organization with EIN ${ein} appears in the published IRS datasets.`,
        DESCRIPTION_MAX,
      )}
      canonical={canonical}
      // Absent and invalid EINs must not become a crawlable URL space.
      robots="noindex, nofollow"
    >
      <h1 style="margin-top:40px">{invalid ? "Not a valid EIN" : "Not in the index"}</h1>
      <p class="identity">
        <span class="ein">{invalid ? ein : `EIN ${ein}`}</span>
      </p>
      <p class="lede prose">
        {invalid
          ? "Expected nine digits, with or without a hyphen, for example 27-1067272."
          : "That is a well-formed EIN, and no organization with it appears in the IRS datasets this site publishes. That is a real answer rather than an error."}
      </p>
      {invalid ? (
        <p class="prose">
          <a href="/">Try another EIN</a>.
        </p>
      ) : (
        <>
          <h2>Why an organization can be legitimately absent</h2>
          <ul class="plain prose">
            <li>
              <strong>Churches and their integrated auxiliaries</strong> are exempt without applying
              and are largely absent from the Business Master File.
            </li>
            <li>
              <strong>Government instrumentalities</strong> — school districts, tribal governments,
              public hospitals — are exempt under different provisions.
            </li>
            <li>
              <strong>Recently recognized organizations</strong> take a monthly cycle or two to
              appear.
            </li>
            <li>
              <strong>Some EIN prefixes were never issued.</strong> Ten of the hundred possible
              two-digit prefixes have no organizations at all.
            </li>
          </ul>
          <p class="prose">
            Check the <a href="https://apps.irs.gov/app/eos/">IRS Tax Exempt Organization Search</a>{" "}
            directly before concluding anything, and <a href="/">try another EIN</a>.
          </p>
        </>
      )}
      {invalid ? null : <HouseSponsor card={card} verdict="not_found" />}
      {invalid ? null : <NewsletterStrip verdict="not_found" />}
      <Disclosure />
    </Page>
  );
};
