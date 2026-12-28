/**
 * Google Analytics 4 for check.opengrants.io.
 *
 * The measurement ID is OpenGrants' main GA4 property, already loaded on opengrants.io.
 * The linker domains match that site so a visit that starts on opengrants.io and continues
 * here stays one session rather than two unrelated hits.
 *
 * HTML pages pick this up through the shared layout. JSON, robots, sitemap, llms.txt and
 * other non-HTML responses never render that layout, so they stay free of the snippet.
 */

export const GA_MEASUREMENT_ID = "G-3PL114JXKN";

export const GA_LINKER_DOMAINS = [
  "opengrants.io",
  "ops.opengrants.io",
  "funders.opengrants.io",
  "check.opengrants.io",
] as const;

export const GA_GTAG_SRC = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;

/** Standard gtag bootstrap, plus the cross-domain linker the main property already uses. */
export const GA_GTAG_INLINE = [
  "window.dataLayer = window.dataLayer || [];",
  "function gtag(){dataLayer.push(arguments);}",
  "gtag('js', new Date());",
  `gtag('config', '${GA_MEASUREMENT_ID}', {`,
  "  cookie_domain: 'auto',",
  `  linker: { domains: ${JSON.stringify([...GA_LINKER_DOMAINS])} }`,
  "});",
].join("\n");
