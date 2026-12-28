/**
 * Indexation, titles, and outbound-link helpers.
 *
 * The sitemap is a promise that every advertised URL is worth crawling. Stub pages —
 * revoked or missing-from-BMF rows whose checks are mostly "Not checked" — stay reachable
 * for a direct EIN lookup, but they are not that promise.
 */

import type { OrgRow, Report } from "./report";

export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 155;

/** Live `opengrants.io/grants-in-{slug}/` pages, verified against the 50 state URLs. */
const STATE_SLUGS: Record<string, string> = {
  AL: "alabama",
  AK: "alaska",
  AZ: "arizona",
  AR: "arkansas",
  CA: "california",
  CO: "colorado",
  CT: "connecticut",
  DE: "delaware",
  FL: "florida",
  GA: "georgia",
  HI: "hawaii",
  ID: "idaho",
  IL: "illinois",
  IN: "indiana",
  IA: "iowa",
  KS: "kansas",
  KY: "kentucky",
  LA: "louisiana",
  ME: "maine",
  MD: "maryland",
  MA: "massachusetts",
  MI: "michigan",
  MN: "minnesota",
  MS: "mississippi",
  MO: "missouri",
  MT: "montana",
  NE: "nebraska",
  NV: "nevada",
  NH: "new-hampshire",
  NJ: "new-jersey",
  NM: "new-mexico",
  NY: "new-york",
  NC: "north-carolina",
  ND: "north-dakota",
  OH: "ohio",
  OK: "oklahoma",
  OR: "oregon",
  PA: "pennsylvania",
  RI: "rhode-island",
  SC: "south-carolina",
  SD: "south-dakota",
  TN: "tennessee",
  TX: "texas",
  UT: "utah",
  VT: "vermont",
  VA: "virginia",
  WA: "washington",
  WV: "west-virginia",
  WI: "wisconsin",
  WY: "wyoming",
};

const STATE_NAMES: Record<string, string> = {
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
};

/**
 * BMF-active rows with a name have populated check rows: READY, ATTENTION, or BLOCKED
 * with the Business Master File fields filled in. Missing-from-BMF rows are stubs.
 */
export function isIndexableOrg(row: Pick<OrgRow, "in_bmf" | "name">): boolean {
  return row.in_bmf === 1 && Boolean(row.name?.trim());
}

/** SQL predicate matching `isIndexableOrg`, for sitemap generation. */
export const INDEXABLE_ORG_SQL = "in_bmf = 1 AND name IS NOT NULL AND trim(name) != ''";

export function clip(text: string, max: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, Math.max(0, max - 1));
  const space = cut.lastIndexOf(" ");
  const base = space >= Math.floor(max * 0.6) ? cut.slice(0, space) : cut;
  return `${base.trimEnd()}…`;
}

export function stateGrantPage(
  state: string | null | undefined,
): { href: string; name: string } | null {
  const code = (state ?? "").trim().toUpperCase();
  const slug = STATE_SLUGS[code];
  const name = STATE_NAMES[code];
  if (!slug || !name) return null;
  return { href: `https://opengrants.io/grants-in-${slug}/`, name };
}

export function remediationCheckId(report: Report): string | null {
  const blocking = report.blocking_check_ids[0];
  if (blocking) return blocking;
  const issue = report.checks.find((c) => c.status === "warn" || c.status === "fail");
  return issue?.id ?? null;
}

export function breadcrumbList(
  origin: string,
  crumbs: Array<{ name: string; path: string }>,
): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: `${origin}${crumb.path}`,
    })),
  };
}

export function originOf(canonical: string): string {
  return new URL(canonical).origin;
}
