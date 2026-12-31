/**
 * House placements: sponsor card, opportunity preview, newsletter strip, badge share,
 * and the OpenGrants network footer. One sponsor card per page. No modals, no sticky
 * overlays, no pricing copy.
 */

import type { FC } from "hono/jsx";
import { embedSnippet } from "../badge";
import type { OpportunityPreview } from "../opportunities";
import type { HouseCard } from "../placements";
import { NETWORK_LINKS, NEWSLETTER_URL } from "../placements";
import { stateDisplayName } from "../placements";
import type { Readiness } from "../report";

type Track = {
  event: string;
  placement: string;
  target: string;
  verdict?: string;
};

function trackAttrs(track: Track): Record<string, string> {
  const attrs: Record<string, string> = {
    "data-ga-event": track.event,
    "data-placement": track.placement,
    "data-target-product": track.target,
  };
  if (track.verdict) attrs["data-verdict"] = track.verdict;
  return attrs;
}

export const HouseSponsor: FC<{ card: HouseCard; verdict?: Readiness | string }> = ({
  card,
  verdict,
}) => (
  <aside class="house-card" aria-labelledby="house-card-heading">
    <p class="house-kicker">From OpenGrants</p>
    <h2 id="house-card-heading">{card.title}</h2>
    <p>{card.body}</p>
    <p class="house-cta">
      <a
        href={card.href}
        {...trackAttrs({
          event: "house_ad_click",
          placement: card.placement,
          target: card.target,
          verdict,
        })}
      >
        {card.cta}
      </a>
    </p>
  </aside>
);

export const OpportunityPreviewStrip: FC<{
  state: string | null | undefined;
  rows: OpportunityPreview[];
  verdict?: string;
}> = ({ state, rows, verdict }) => {
  if (rows.length === 0) return null;
  const name = stateDisplayName(state) ?? state ?? "this state";
  return (
    <section class="opp-preview" aria-labelledby="opp-preview-heading">
      <h2 id="opp-preview-heading">Open opportunities in {name}</h2>
      <p class="opp-note">Live listings from OpenGrants. Each row opens that opportunity.</p>
      <ol>
        {rows.map((row) => (
          <li>
            <a
              href={row.href}
              {...trackAttrs({
                event: "opportunity_preview_click",
                placement: "opportunity_preview",
                target: "search",
                verdict,
              })}
            >
              {row.title}
            </a>
            {row.funder ? <span class="opp-funder">{row.funder}</span> : null}
          </li>
        ))}
      </ol>
    </section>
  );
};

export const NewsletterStrip: FC<{ verdict?: string }> = ({ verdict }) => (
  <p class="newsletter-strip">
    Funding Friday — weekly notes from OpenGrants.{" "}
    <a
      href={NEWSLETTER_URL}
      {...trackAttrs({
        event: "newsletter_cta_click",
        placement: "newsletter_strip",
        target: "newsletter",
        verdict,
      })}
    >
      Sign up
    </a>
  </p>
);

export const BadgeShare: FC<{ ein: string; origin: string }> = ({ ein, origin }) => {
  const snippet = embedSnippet(ein, origin);
  const page = `${origin}/ein/${ein}`;
  return (
    <section class="badge-share" aria-labelledby="badge-share-heading">
      <h2 id="badge-share-heading">Share this readiness check</h2>
      <p>
        A small badge for READY organizations. It reports a readiness check on published criteria,
        not an eligibility determination.
      </p>
      <p class="badge-preview">
        <img
          src={`/badge/${ein}.svg`}
          width={280}
          height={72}
          alt={`grantcheck readiness check for EIN ${ein}`}
        />
      </p>
      <p class="badge-actions">
        <button
          type="button"
          class="link"
          data-copy={page}
          {...trackAttrs({
            event: "badge_copy",
            placement: "badge_share",
            target: "badge",
            verdict: "ready",
          })}
        >
          Copy link
        </button>
        {" · "}
        <button
          type="button"
          class="link"
          data-copy={snippet}
          {...trackAttrs({
            event: "badge_copy",
            placement: "badge_embed",
            target: "badge",
            verdict: "ready",
          })}
        >
          Copy embed snippet
        </button>
      </p>
      <p class="hint">
        Embed snippet links back to <span class="mono">{page}</span>.
      </p>
    </section>
  );
};

export const NetworkStrip: FC = () => (
  <nav class="network-strip" aria-label="OpenGrants network">
    <span class="network-label">OpenGrants network</span>
    {NETWORK_LINKS.map((link) => (
      <a
        href={link.href}
        {...trackAttrs({
          event: "network_link_click",
          placement: "network_footer",
          target: link.target,
        })}
      >
        {link.label}
      </a>
    ))}
  </nav>
);

export const PLACEMENT_CSS = `
.page-rail { display: grid; gap: 28px; margin-top: 8px; }
@media (min-width: 880px) {
  .page-rail { grid-template-columns: minmax(0, 1fr) 260px; align-items: start; }
}
.house-card {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 16px 18px;
  background: var(--paper-tint);
  min-height: 168px;
}
.house-card .house-kicker {
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ink-faint);
}
.house-card h2 { margin: 0 0 8px; font-size: 1.02rem; }
.house-card p { margin: 0 0 10px; font-size: 14.5px; color: var(--ink-soft); }
.house-card .house-cta { margin: 0; }
.house-card a:focus-visible, .network-strip a:focus-visible, .newsletter-strip a:focus-visible,
.opp-preview a:focus-visible, .badge-share button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.opp-preview {
  margin: 28px 0 8px;
  min-height: 0;
}
.opp-preview h2 { margin-top: 0; }
.opp-preview .opp-note { font-size: 14px; color: var(--muted); margin: 0 0 10px; }
.opp-preview ol { margin: 0; padding-left: 1.2em; }
.opp-preview li { margin: 8px 0; }
.opp-preview .opp-funder { display: block; font-size: 13.5px; color: var(--ink-soft); }
.newsletter-strip {
  margin: 28px 0 0;
  padding: 12px 0;
  border-top: 1px solid var(--line-soft);
  font-size: 14.5px;
  color: var(--ink-soft);
}
.badge-share { margin: 28px 0 8px; }
.badge-share h2 { margin-top: 0; }
.badge-preview { margin: 12px 0; }
.badge-actions { margin: 8px 0; }
.network-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 16px;
  width: 100%;
  margin-top: 8px;
  font-size: 13.5px;
}
.network-strip .network-label { color: var(--muted); }
.network-strip a { color: var(--ink-soft); }
`;

/** Click tracking and clipboard helpers. HTML pages only; layout never runs on JSON. */
export const PLACEMENT_SCRIPT = `
(function () {
  function send(el) {
    if (!el || typeof gtag !== "function") return;
    var name = el.getAttribute("data-ga-event");
    if (!name) return;
    var params = {
      placement: el.getAttribute("data-placement") || "",
      target_product: el.getAttribute("data-target-product") || ""
    };
    var verdict = el.getAttribute("data-verdict");
    if (verdict) params.verdict = verdict;
    gtag("event", name, params);
  }
  document.addEventListener("click", function (event) {
    var node = event.target;
    if (!node || !node.closest) return;
    var tracked = node.closest("[data-ga-event]");
    if (tracked) send(tracked);
    var copy = node.closest("[data-copy]");
    if (!copy) return;
    var value = copy.getAttribute("data-copy") || "";
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value);
    }
  });
})();
`;
