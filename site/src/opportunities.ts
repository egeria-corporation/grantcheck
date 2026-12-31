/**
 * Live open-opportunity preview for READY EIN pages.
 *
 * The public OpenGrants REST search is GET /functions/v1/grants-api. It requires a
 * Bearer key (`OPENGRANTS_API_KEY`). Results are cached by state+sector. Any miss,
 * timeout, or malformed payload hides the strip — the readiness report never waits
 * on a failed enrichment, and never fails because of one.
 */

export const GRANTS_API = "https://ops.opengrants.io/functions/v1/grants-api";
export const SEARCH_FALLBACK = "https://ops.opengrants.io/grants";
export const PREVIEW_TIMEOUT_MS = 800;
export const PREVIEW_CACHE_TTL_SECONDS = 12 * 60 * 60;
export const PREVIEW_LIMIT = 3;

export type OpportunityPreview = {
  id: string;
  title: string;
  funder: string | null;
  href: string;
};

export type PreviewEnv = {
  OPENGRANTS_API_KEY?: string;
};

type CacheLike = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
};

const memoryCache = new Map<string, { expires: number; body: string }>();

export function nteeCategory(ntee: string | null | undefined): string | null {
  const group = (ntee ?? "").trim().toUpperCase()[0];
  if (!group) return null;
  const map: Record<string, string> = {
    A: "Arts & Culture",
    B: "Education",
    C: "Environment",
    E: "Health",
    F: "Health",
    G: "Health",
    H: "Health",
    J: "Employment",
    K: "Agriculture",
    L: "Social Services",
    O: "Youth",
    P: "Social Services",
    S: "Community Development",
    U: "Technology",
    V: "Research",
  };
  return map[group] ?? null;
}

export function listingHref(id: string | null | undefined): string {
  const clean = (id ?? "").trim();
  if (!clean) return SEARCH_FALLBACK;
  return `https://ops.opengrants.io/grant/${encodeURIComponent(clean)}`;
}

function cacheRequest(state: string, sector: string | null): Request {
  const params = new URLSearchParams({ state, sector: sector ?? "" });
  return new Request(`https://check.opengrants.io/__cache/opportunities?${params.toString()}`);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function itemsFromPayload(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  const obj = asRecord(payload);
  if (!obj) return [];
  for (const key of ["data", "grants", "results", "opportunities"]) {
    const value = obj[key];
    if (Array.isArray(value)) return value;
    const nested = asRecord(value);
    if (nested) {
      for (const inner of ["data", "grants", "results", "opportunities"]) {
        if (Array.isArray(nested[inner])) return nested[inner] as unknown[];
      }
    }
  }
  return [];
}

export function parseOpportunities(payload: unknown): OpportunityPreview[] {
  const out: OpportunityPreview[] = [];
  for (const item of itemsFromPayload(payload)) {
    const row = asRecord(item);
    if (!row) continue;
    const id = row.id ?? row.opportunity_id ?? row.grant_id;
    const title = row.title ?? row.name;
    if (typeof id !== "string" && typeof id !== "number") continue;
    if (typeof title !== "string" || !title.trim()) continue;
    const funderRaw = row.funder_name ?? row.funder ?? row.agency;
    out.push({
      id: String(id),
      title: title.trim(),
      funder: typeof funderRaw === "string" && funderRaw.trim() ? funderRaw.trim() : null,
      href: listingHref(String(id)),
    });
    if (out.length >= PREVIEW_LIMIT) break;
  }
  return out;
}

async function readCache(
  cache: CacheLike | null,
  request: Request,
): Promise<OpportunityPreview[] | null> {
  if (cache) {
    const hit = await cache.match(request);
    if (hit) {
      try {
        return parseOpportunities(await hit.json());
      } catch {
        return null;
      }
    }
  }
  const mem = memoryCache.get(request.url);
  if (mem && mem.expires > Date.now()) {
    try {
      return parseOpportunities(JSON.parse(mem.body));
    } catch {
      return null;
    }
  }
  return null;
}

async function writeCache(
  cache: CacheLike | null,
  request: Request,
  rows: OpportunityPreview[],
): Promise<void> {
  const body = JSON.stringify({ grants: rows });
  memoryCache.set(request.url, {
    expires: Date.now() + PREVIEW_CACHE_TTL_SECONDS * 1000,
    body,
  });
  if (!cache) return;
  const response = new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${PREVIEW_CACHE_TTL_SECONDS}`,
    },
  });
  await cache.put(request, response);
}

function defaultCache(): CacheLike | null {
  try {
    return typeof caches !== "undefined" ? caches.default : null;
  } catch {
    return null;
  }
}

async function fetchGrants(
  key: string,
  state: string,
  category: string | null,
  fetchImpl: typeof fetch,
): Promise<OpportunityPreview[]> {
  const params = new URLSearchParams({
    states: state,
    status: "open",
    opportunity_type: "open",
    limit: String(PREVIEW_LIMIT),
  });
  if (category) params.set("category", category);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PREVIEW_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${GRANTS_API}?${params.toString()}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    if (!response.ok) return [];
    return parseOpportunities(await response.json());
  } finally {
    clearTimeout(timer);
  }
}

export type PreviewRequest = {
  env: PreviewEnv;
  state: string | null | undefined;
  ntee?: string | null;
  fetchImpl?: typeof fetch;
  cache?: CacheLike | null;
};

/**
 * Return up to three open opportunities, or an empty list.
 *
 * Empty means "hide the strip". Callers must not treat emptiness as an error.
 */
export async function previewOpportunities(req: PreviewRequest): Promise<OpportunityPreview[]> {
  const key = req.env.OPENGRANTS_API_KEY?.trim();
  const state = (req.state ?? "").trim().toUpperCase();
  if (!key || !/^[A-Z]{2}$/.test(state)) return [];

  const sector = nteeCategory(req.ntee);
  const cache = req.cache === undefined ? defaultCache() : req.cache;
  const request = cacheRequest(state, sector);
  const fetchImpl = req.fetchImpl ?? fetch;

  try {
    const cached = await readCache(cache, request);
    if (cached && cached.length > 0) return cached.slice(0, PREVIEW_LIMIT);

    let rows = await fetchGrants(key, state, sector, fetchImpl);
    if (rows.length === 0 && sector) {
      rows = await fetchGrants(key, state, null, fetchImpl);
    }
    if (rows.length === 0) return [];
    await writeCache(cache, request, rows);
    return rows;
  } catch {
    return [];
  }
}

/** Test helper: drop the in-memory cache between cases. */
export function resetPreviewMemoryCache(): void {
  memoryCache.clear();
}
