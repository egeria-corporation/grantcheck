/**
 * Shareable readiness badge for READY organizations.
 *
 * The SVG is a small, dated statement of the current verdict. It is a readiness
 * check on published criteria, not an eligibility determination.
 */

import type { Report } from "./report";
import { VERDICT_LABEL } from "./report";

export const BADGE_WIDTH = 280;
export const BADGE_HEIGHT = 72;

function xml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function badgeVintage(report: Report): string {
  return report.vintages[0]?.published ?? "undated";
}

export function renderBadgeSvg(report: Report): string {
  const verdict = VERDICT_LABEL[report.readiness] ?? report.readiness;
  const vintage = badgeVintage(report);
  const ein = report.ein;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${BADGE_WIDTH}" height="${BADGE_HEIGHT}" viewBox="0 0 ${BADGE_WIDTH} ${BADGE_HEIGHT}" role="img" aria-labelledby="title desc">
  <title id="title">grantcheck readiness: ${xml(verdict)}</title>
  <desc id="desc">EIN ${xml(ein)}. Dataset vintage ${xml(vintage)}. Readiness check on published criteria, not an eligibility determination.</desc>
  <rect width="${BADGE_WIDTH}" height="${BADGE_HEIGHT}" rx="8" fill="#12594a"/>
  <text x="14" y="24" fill="#e6f2ee" font-family="system-ui, sans-serif" font-size="11" font-weight="650">grantcheck · ${xml(verdict)}</text>
  <text x="14" y="42" fill="#ffffff" font-family="ui-monospace, monospace" font-size="12">EIN ${xml(ein)}</text>
  <text x="14" y="60" fill="#d5ebe3" font-family="system-ui, sans-serif" font-size="10">Vintage ${xml(vintage)} · published criteria, not eligibility</text>
</svg>
`;
}

export function embedSnippet(ein: string, origin = "https://check.opengrants.io"): string {
  const page = `${origin}/ein/${ein}`;
  const svg = `${origin}/badge/${ein}.svg`;
  return `<a href="${page}"><img src="${svg}" width="${BADGE_WIDTH}" height="${BADGE_HEIGHT}" alt="grantcheck readiness check for EIN ${ein}"></a>`;
}
