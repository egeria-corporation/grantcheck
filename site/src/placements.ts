/**
 * Intent-routed house placements for check.opengrants.io.
 *
 * One quiet, labeled OpenGrants card per page. Routing is deterministic from the
 * page and, on EIN reports, from the verdict and EIN — never random — so a cached
 * HTML response stays stable. Copy stays on published-criteria guidance: no prices,
 * trials, discounts, or meeting offers.
 */

import type { Readiness, Report } from "./report";

export const SEARCH_URL = "https://ops.opengrants.io/grants";
export const AGENTS_URL = "https://opengrants.io/agents/";
export const GMS_URL = "https://gms.opengrants.io";
export const WHITELABEL_URL = "https://opengrants.io/opengrants-whitelabel/";
export const CONSULTANTS_URL = "https://opengrants.io/consultants/";
export const API_DOCS_URL = "https://ops.opengrants.io/api-docs";
export const MCP_URL = "https://mcp.opengrants.io/mcp";
export const NEWSLETTER_URL = "https://opengrants.io/opengrants-newsletter-signup/";
export const FUNDERS_URL = "https://funders.opengrants.io";
export const EGERIA_RESEARCH_URL = "https://egeriaresearch.org";

/**
 * expertgrants.org returned HTTP 200 with real HTML when checked, but the homepage
 * is a scheduling-hours record rather than an OpenGrants grants property, so it is
 * omitted from the network strip.
 */
export const EXPERT_GRANTS_INCLUDED = false;

export type TargetProduct =
  | "search"
  | "agents"
  | "gms"
  | "whitelabel"
  | "consultants"
  | "api"
  | "mcp"
  | "newsletter"
  | "funders"
  | "egeria_research"
  | "badge";

export type HouseCard = {
  href: string;
  title: string;
  body: string;
  cta: string;
  target: TargetProduct;
  placement: string;
};

export type PlacementContext = {
  page:
    | "ein"
    | "ein_missing"
    | "check"
    | "roster"
    | "bulk"
    | "data"
    | "methodology"
    | "landing"
    | "other";
  path?: string;
  checkId?: string;
  ein?: string;
  verdict?: Readiness;
  state?: string | null;
  stateName?: string | null;
  inBmf?: boolean;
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
  DC: "the District of Columbia",
};

export function stateDisplayName(state: string | null | undefined): string | null {
  const code = (state ?? "").trim().toUpperCase();
  return STATE_NAMES[code] ?? (code || null);
}

/** FNV-1a 32-bit. Stable across caches and runtimes; not used for security. */
export function stableHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function pickRotated<T>(items: readonly T[], seed: string): T {
  if (items.length === 0) {
    throw new Error("pickRotated requires at least one item");
  }
  return items[stableHash(seed) % items.length] as T;
}

function searchCard(stateName: string | null, placement: string): HouseCard {
  const where = stateName ? `${stateName} organizations` : "organizations";
  return {
    href: SEARCH_URL,
    title: `Browse open opportunities for ${where}`,
    body: "Search currently open opportunities listed for this location. This directory is separate from the readiness check on this page.",
    cta: "Open opportunity search",
    target: "search",
    placement,
  };
}

function agentsCard(placement: string): HouseCard {
  return {
    href: AGENTS_URL,
    title: "OpenGrants Agents",
    body: "Matching opportunities and running a raise is a different question from mechanical readiness on published IRS criteria.",
    cta: "See OpenGrants Agents",
    target: "agents",
    placement,
  };
}

function gmsFiscalCard(placement: string): HouseCard {
  return {
    href: GMS_URL,
    title: "Fiscal sponsorship and award management",
    body: "Groups that need a fiscal sponsor to receive grant funding can use OpenGrants GMS, open-source grants management for funders and grantees. This page is a readiness check on published criteria, not an eligibility determination.",
    cta: "Open OpenGrants GMS",
    target: "gms",
    placement,
  };
}

function gmsCard(placement: string, audience: "post_award" | "funders"): HouseCard {
  if (audience === "funders") {
    return {
      href: GMS_URL,
      title: "OpenGrants GMS for funders",
      body: "Open-source grants management for funders and grantees: opportunities, awards, reports, and payment records.",
      cta: "Open OpenGrants GMS",
      target: "gms",
      placement,
    };
  }
  return {
    href: GMS_URL,
    title: "OpenGrants GMS",
    body: "Open-source grants management for funders and grantees after an award is in motion.",
    cta: "Open OpenGrants GMS",
    target: "gms",
    placement,
  };
}

function apiCard(placement: string): HouseCard {
  return {
    href: API_DOCS_URL,
    title: "OpenGrants API",
    body: "Programmatic access to grants, contracts, and funders. The hosted grantcheck JSON API on this site stays open and needs no key.",
    cta: "Read the API docs",
    target: "api",
    placement,
  };
}

function mcpCard(placement: string): HouseCard {
  return {
    href: MCP_URL,
    title: "Hosted OpenGrants MCP",
    body: "A Model Context Protocol server for agents that need opportunity search alongside this readiness check.",
    cta: "Open the MCP endpoint",
    target: "mcp",
    placement,
  };
}

function whitelabelCard(placement: string): HouseCard {
  return {
    href: WHITELABEL_URL,
    title: "OpenGrants Whitelabel",
    body: "Grant discovery under your own brand, for teams that already run a roster of organizations.",
    cta: "See OpenGrants Whitelabel",
    target: "whitelabel",
    placement,
  };
}

function consultantsCard(placement: string): HouseCard {
  return {
    href: CONSULTANTS_URL,
    title: "OpenGrants for consultants",
    body: "A dedicated path for consultants checking readiness across a client roster.",
    cta: "See the consultants path",
    target: "consultants",
    placement,
  };
}

function isPostAwardCheck(checkId: string | undefined): boolean {
  return checkId === "single_audit";
}

function einNeedsFiscalSponsor(ctx: PlacementContext): boolean {
  if (ctx.page === "ein_missing") return true;
  if (ctx.inBmf === false) return true;
  return ctx.verdict === "blocked" || ctx.verdict === "not_found";
}

/**
 * Choose the single house card for a page. EIN pages hash the EIN when more than
 * one product fits, so the same organization always sees the same card.
 */
export function houseCardFor(ctx: PlacementContext): HouseCard {
  const seed = ctx.ein ?? ctx.path ?? ctx.page;
  const placement = `house_${ctx.page}`;

  if (ctx.page === "ein" || ctx.page === "ein_missing") {
    if (einNeedsFiscalSponsor(ctx)) return gmsFiscalCard(placement);
    const stateName = ctx.stateName ?? stateDisplayName(ctx.state);
    return pickRotated([searchCard(stateName, placement), agentsCard(placement)], seed);
  }

  if (ctx.page === "check") {
    if (isPostAwardCheck(ctx.checkId)) return gmsCard(placement, "post_award");
    return pickRotated([searchCard(null, placement), agentsCard(placement)], ctx.checkId ?? seed);
  }

  if (ctx.page === "roster" || ctx.page === "bulk") {
    return pickRotated(
      [gmsCard(placement, "funders"), whitelabelCard(placement), consultantsCard(placement)],
      seed,
    );
  }

  if (ctx.page === "data" || ctx.page === "methodology") {
    return pickRotated([apiCard(placement), mcpCard(placement)], seed);
  }

  if (ctx.page === "landing") {
    return searchCard(null, placement);
  }

  return pickRotated([searchCard(null, placement), agentsCard(placement)], seed);
}

export function houseCardForReport(
  report: Report,
  opts: { inBmf: boolean; canonicalPath?: string },
): HouseCard {
  return houseCardFor({
    page: "ein",
    path: opts.canonicalPath,
    ein: report.ein,
    verdict: report.readiness,
    state: report.organization?.state,
    inBmf: opts.inBmf,
  });
}

export type NetworkLink = {
  href: string;
  label: string;
  target: TargetProduct;
};

export const NETWORK_LINKS: NetworkLink[] = [
  { href: SEARCH_URL, label: "OpenGrants Search", target: "search" },
  { href: AGENTS_URL, label: "Agents", target: "agents" },
  { href: GMS_URL, label: "GMS", target: "gms" },
  { href: API_DOCS_URL, label: "API", target: "api" },
  { href: FUNDERS_URL, label: "Funder Graph", target: "funders" },
  { href: EGERIA_RESEARCH_URL, label: "Egeria Research", target: "egeria_research" },
];

/** All authored placement strings, for the no-pricing-copy guard. */
export function allPlacementCopy(): string[] {
  const samples: PlacementContext[] = [
    { page: "ein", ein: "27-1067272", verdict: "ready", state: "CA", inBmf: true },
    { page: "ein", ein: "27-1067272", verdict: "attention", state: "CA", inBmf: true },
    { page: "ein", ein: "27-1067272", verdict: "blocked", state: "CA", inBmf: true },
    { page: "ein", ein: "27-0000001", verdict: "not_found", inBmf: false },
    { page: "ein_missing", ein: "27-0000001" },
    { page: "check", checkId: "single_audit" },
    { page: "check", checkId: "exempt_status" },
    { page: "roster", path: "/roster" },
    { page: "bulk", path: "/bulk" },
    { page: "data", path: "/data" },
    { page: "methodology", path: "/methodology" },
    { page: "landing", path: "/" },
  ];
  const cards = samples.map((ctx) => houseCardFor(ctx));
  // Force both sides of each rotation so unused variants are still guarded.
  const extras: HouseCard[] = [
    searchCard("California", "house_ein"),
    agentsCard("house_ein"),
    gmsFiscalCard("house_ein"),
    gmsCard("house_check", "post_award"),
    gmsCard("house_roster", "funders"),
    apiCard("house_data"),
    mcpCard("house_data"),
    whitelabelCard("house_roster"),
    consultantsCard("house_roster"),
  ];
  const lines = [
    ...cards.flatMap((c) => [c.title, c.body, c.cta]),
    ...extras.flatMap((c) => [c.title, c.body, c.cta]),
    ...NETWORK_LINKS.map((l) => l.label),
    "From OpenGrants",
    "OpenGrants network",
    "Funding Friday — weekly notes from OpenGrants.",
    "Sign up",
    "Open opportunities in California",
    "Live listings from OpenGrants. Each row opens that opportunity.",
    "Copy link",
    "Copy embed snippet",
    "Readiness check on published criteria, not an eligibility determination.",
  ];
  return lines;
}
