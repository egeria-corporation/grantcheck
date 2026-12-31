/**
 * Indexation, titles, and outbound-link helpers.
 *
 * The sitemap is a promise that every advertised URL is worth crawling. Stub pages —
 * revoked or missing-from-BMF rows whose checks are mostly "Not checked" — stay reachable
 * for a direct EIN lookup, but they are not that promise.
 */

import { AGRICULTURE_STATE_ALLOWLIST, STATE_SECTOR_ALLOWLIST } from "./opengrants-allowlist";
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

const AGRICULTURE_SLUGS: Record<string, string> = {
  ...STATE_SLUGS,
  DC: "district-of-columbia",
  PR: "puerto-rico",
  GU: "guam",
  VI: "u-s-virgin-islands",
  AS: "american-samoa",
  MP: "northern-mariana-islands",
};

export type OutboundLink = { href: string; label: string };

function stateSectorHref(stateSlug: string, sector: string): string | null {
  if (!STATE_SECTOR_ALLOWLIST.has(`${stateSlug}/${sector}`)) return null;
  return `https://opengrants.io/grants-in-${stateSlug}/${sector}/`;
}

/**
 * Map an NTEE major group and mailing-address state to a verified OpenGrants sector URL.
 * Never synthesizes a `/grants-in-{state}/{sector}/` path that is not on the allowlist.
 */
export function sectorGrantPage(
  ntee: string | null | undefined,
  state: string | null | undefined,
): OutboundLink | null {
  const group = (ntee ?? "").trim().toUpperCase()[0];
  if (!group) return null;
  const code = (state ?? "").trim().toUpperCase();
  const stateSlug = STATE_SLUGS[code];
  const stateName = STATE_NAMES[code];

  if (group === "K") {
    const agSlug = AGRICULTURE_SLUGS[code];
    if (agSlug && AGRICULTURE_STATE_ALLOWLIST.has(agSlug)) {
      return {
        href: `https://opengrants.io/grants-in-agriculture/${agSlug}/`,
        label: `Browse agriculture grants in ${STATE_NAMES[code] ?? agSlug}`,
      };
    }
    return {
      href: "https://opengrants.io/grants-in-agriculture/",
      label: "Browse agriculture grants",
    };
  }

  const allowlisted = (sector: string, noun: string): OutboundLink | null => {
    if (!stateSlug || !stateName) return null;
    const href = stateSectorHref(stateSlug, sector);
    return href ? { href, label: `Browse ${noun} grants in ${stateName}` } : null;
  };

  if (group === "A") return allowlisted("arts-culture", "arts and culture");
  if (group === "B") {
    return (
      allowlisted("education", "education") ?? {
        href: "https://opengrants.io/education/",
        label: "Browse education grants",
      }
    );
  }
  if (group === "C") return allowlisted("environment", "environment");
  if (group === "E" || group === "G" || group === "H") {
    return (
      allowlisted("healthcare", "health") ?? {
        href: "https://opengrants.io/hospital-grant-funding/",
        label: "Browse hospital and health grant funding",
      }
    );
  }
  if (group === "F") {
    return { href: "https://opengrants.io/mental-health/", label: "Browse mental health grants" };
  }
  if (group === "J") {
    return {
      href: "https://opengrants.io/workforce-training/",
      label: "Browse workforce training grants",
    };
  }
  if (group === "L" || group === "P") return allowlisted("social-services", "social services");
  if (group === "M") {
    return {
      href: "https://opengrants.io/emergency-services-grants/",
      label: "Browse emergency services grants",
    };
  }
  if (group === "N") {
    return {
      href: "https://opengrants.io/guides/outdoor-nonprofit-grants/",
      label: "Read the outdoor nonprofit grants guide",
    };
  }
  if (group === "O") {
    return { href: "https://opengrants.io/youth-grants/", label: "Browse youth grants" };
  }
  if (group === "S") {
    return (
      allowlisted("community-development", "community development") ?? {
        href: "https://opengrants.io/community-building/",
        label: "Browse community-building grants",
      }
    );
  }
  if (group === "T") {
    return {
      href: "https://opengrants.io/philanthropic/",
      label: "Browse philanthropic grants",
    };
  }
  if (group === "U") return allowlisted("technology", "technology");
  if (group === "V") return allowlisted("research", "research");
  if (group === "X") {
    return {
      href: "https://opengrants.io/guides/faith-based-orgs-grants/",
      label: "Read the faith-based organization grants guide",
    };
  }
  return null;
}

const READINESS_GUIDES: Record<string, OutboundLink> = {
  sam_registration: {
    href: "https://opengrants.io/encyclopedia/readiness/sam-gov-and-uei-registration/",
    label: "Read the SAM.gov and UEI registration guide",
  },
  sam_expiration: {
    href: "https://opengrants.io/encyclopedia/readiness/sam-gov-and-uei-registration/",
    label: "Read the SAM.gov and UEI registration guide",
  },
  uei: {
    href: "https://opengrants.io/encyclopedia/readiness/sam-gov-and-uei-registration/",
    label: "Read the SAM.gov and UEI registration guide",
  },
  single_audit: {
    href: "https://opengrants.io/encyclopedia/award-management/the-single-audit/",
    label: "Read the single audit guide",
  },
  exempt_status: {
    href: "https://opengrants.io/encyclopedia/readiness/grant-eligibility-explained/",
    label: "Read how grant eligibility is explained",
  },
  pub78_deductibility: {
    href: "https://opengrants.io/encyclopedia/readiness/grant-eligibility-explained/",
    label: "Read how grant eligibility is explained",
  },
  organization_type: {
    href: "https://opengrants.io/encyclopedia/readiness/grant-eligibility-explained/",
    label: "Read how grant eligibility is explained",
  },
  auto_revocation: {
    href: "https://opengrants.io/encyclopedia/readiness/grant-eligibility-explained/",
    label: "Read how grant eligibility is explained",
  },
  filing_recency: {
    href: "https://opengrants.io/grant-readiness-checklist-sort-it-by-the-clock/",
    label: "Read the grant readiness checklist",
  },
  most_recent_filing: {
    href: "https://opengrants.io/grant-readiness-checklist-sort-it-by-the-clock/",
    label: "Read the grant readiness checklist",
  },
  ntee: {
    href: "https://opengrants.io/grant-readiness-checklist-sort-it-by-the-clock/",
    label: "Read the grant readiness checklist",
  },
};

export function readinessGuideForCheck(checkId: string | null | undefined): OutboundLink | null {
  if (!checkId) return null;
  return READINESS_GUIDES[checkId] ?? null;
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
