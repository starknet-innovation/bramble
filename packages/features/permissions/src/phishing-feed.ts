/**
 * Live phishing blocklist feed (issue #34). Fetches a maintained list of
 * malicious registrable domains from a configurable source, validates the
 * payload, and caches it in a plain (non-secret) local store. The list is
 * refreshed on a TTL cadence and always degrades safely: an unreachable or
 * malformed source falls back to the last good cache, and — because the bundled
 * baseline list in `blocklist.ts` is consulted independently — protection never
 * drops below the shipped baseline (fail-safe, not fail-open).
 *
 * Network, storage, and clock are injected so this module stays pure at its
 * edges and unit-testable without a real network; the background worker wires
 * the real `fetch` and the local storage adapter. It only ever holds and exposes a
 * set of exact-match domains — the wallet's own heuristics cover fuzzy /
 * lookalike detection — so the payload we consume is deliberately narrow.
 *
 * Wire format (JSON): `{ "blocklist": string[], "version"?: number }`. Entries
 * are registrable domains ("evil.com"); a match blocks the domain and all its
 * subdomains. For drop-in compatibility with the de-facto web3 phishing list
 * (MetaMask's eth-phishing-detect), a `blacklist` key is accepted as an alias
 * and any additional fields (fuzzylist, whitelist, tolerance) are ignored.
 */
import {
  type BoundedHttpFetch,
  type BoundedHttpResponse,
  fetchBoundedJson,
  HTTP_BODY_LIMITS,
} from "@bramble/core/http-json";
import { isRecord } from "@bramble/core/json";
import type { KeyValueStore } from "@bramble/store/kv";
import {
  MAX_PHISHING_DOMAIN_CHARS,
  MAX_PHISHING_DOMAINS,
  normalizePhishingDomain,
  phishingDomainChars,
  readPhishingCache,
  writePhishingCache,
} from "./phishing-feed-cache";

export { PHISHING_FEED_STORE_KEY } from "./phishing-feed-cache";

// Clock boundary for this module: the feed's TTL is the only time it reads, and
// callers may inject their own clock. Kept local so the phishing feed does not
// depend on an unrelated feature package for a one-line reader.
const systemClock = (): number => Date.now();

/**
 * Default maintained source: MetaMask's eth-phishing-detect config, the
 * de-facto web3 phishing list, read from the repository's `src/config.json`.
 * The old GitHub Pages copy (`metamask.github.io/.../v1/config.json`) returns
 * 404, so the live list never loaded (issue 772). It is served as `text/plain`;
 * the bounded fetch doesn't check the content type, and it rejects redirects.
 * It is read without a host permission: the file allows any origin
 * (`Access-Control-Allow-Origin: *`) and the extension CSP allows HTTPS
 * connections. Granting a new host here would let Chrome disable the wallet on
 * update for users whose existing grants don't cover it. Configurable per deployment via the
 * `source` option; another source needs CORS or a reviewed host permission.
 */
export const DEFAULT_PHISHING_FEED_URL =
  "https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json";

// Refresh cadence: refetch only when the list in use is older than this. The MV3
// worker warms the feed on startup, so in practice the list refreshes on the
// first wake after the TTL lapses.
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Minimal HTTP response subset consumed from the injected fetch: the shared
 * bounded-read shape.
 */
export type PhishingFeedResponse = BoundedHttpResponse;

/**
 * Injectable network fetch used only by the background worker. Production wires
 * the shared `untrustedFetch`, which carries the boundary's request options (no
 * cookies, no referrer, redirects refused) and its deadline signal through to
 * the real `fetch`. Reads go through the shared bounded reader either way, so a
 * source that answers with an endless or never-finished body is cut off rather
 * than buffered into the worker even when a test double ignores the options.
 */
export type PhishingFeedFetch = BoundedHttpFetch;

/**
 * The live feed: a synchronous snapshot accessor for enforcement plus an async
 * refresh the background drives on a cadence. `cacheWriteFailed` reports
 * whether the most recent attempt to persist a fetched list failed (for
 * example on a storage quota error), so the failure is observable rather than
 * silently costing the next worker wake its cached protection. `health`
 * reports how current the list is, for support diagnostics.
 */
export type PhishingFeed = {
  readonly blockedDomains: () => ReadonlySet<string>;
  readonly cacheWriteFailed: () => boolean;
  readonly health: () => PhishingFeedHealth;
  readonly refresh: () => Promise<ReadonlySet<string>>;
};

/**
 * A list older than this is reported stale: four refresh windows missed. A
 * source that quietly stops answering (the old feed returned 404 unnoticed,
 * issue 772) then shows in diagnostics instead of only in reduced protection.
 */
export const PHISHING_FEED_STALE_AFTER_MS = 4 * DEFAULT_TTL_MS;

/**
 * How current the live list is. Counts and whole hours only, no timestamps:
 * `ageHours` is the age of the list in use (null before one has loaded), and
 * `consecutiveFailures` counts fetches that failed since the last success in
 * this worker. `stale` is true when nothing has loaded or the list is older
 * than {@link PHISHING_FEED_STALE_AFTER_MS}.
 */
export type PhishingFeedHealth = {
  readonly ageHours: number | null;
  readonly cacheWriteFailed: boolean;
  readonly consecutiveFailures: number;
  readonly domains: number;
  readonly stale: boolean;
};

const HOUR_MS = 60 * 60 * 1000;

// Normalizes and de-duplicates entries up to both caps: the count keeps the
// cache inside its chunk budget, the size keeps it from crowding the wallet's
// own storage. Non-string and malformed entries are skipped.
const boundedDomains = (raw: readonly unknown[]): readonly string[] => {
  const seen = new Set<string>();
  const domains: string[] = [];
  let chars = 0;
  for (const entry of raw) {
    const domain = typeof entry === "string" ? normalizePhishingDomain(entry) : null;
    if (domain === null || seen.has(domain)) {
      continue;
    }
    chars += phishingDomainChars(domain);
    if (chars > MAX_PHISHING_DOMAIN_CHARS) {
      break;
    }
    seen.add(domain);
    domains.push(domain);
    if (domains.length >= MAX_PHISHING_DOMAINS) {
      break;
    }
  }
  return domains;
};

/**
 * Parses a feed payload into a de-duplicated, normalized domain list. Returns
 * null when the payload is not the expected shape (missing `blocklist` /
 * `blacklist` array) so the caller treats it as a fetch failure and falls back;
 * a well-formed but empty list parses to `[]` and is accepted.
 */
export const parsePhishingFeed = (body: unknown): readonly string[] | null => {
  if (!isRecord(body)) {
    return null;
  }
  const raw = body["blocklist"] ?? body["blacklist"];
  return Array.isArray(raw) ? boundedDomains(raw) : null;
};

/**
 * Creates the storage-backed phishing feed. On {@link PhishingFeed.refresh} it
 * loads the last cached list into memory unless the list in use is newer, then
 * refetches only when the list in use is past its TTL, dated after the clock, or
 * absent; a failed or malformed fetch keeps the snapshot so the domain set never
 * regresses on a transient outage. A fresh list whose cache write failed is
 * written again instead. The clock and fetch are injected; the background wires
 * the real ones.
 */
export const createPhishingFeed = ({
  fetch,
  now = systemClock,
  source = DEFAULT_PHISHING_FEED_URL,
  store,
  ttlMs = DEFAULT_TTL_MS,
}: {
  readonly fetch: PhishingFeedFetch;
  readonly now?: () => number;
  readonly source?: string;
  readonly store: KeyValueStore;
  readonly ttlMs?: number;
}): PhishingFeed => {
  let snapshot: ReadonlySet<string> = new Set();
  let writeFailed = false;
  // When the list in use was fetched, and fetches failed since the last success.
  let loadedAt: number | null = null;
  let failures = 0;

  const setSnapshot = (domains: readonly string[], fetchedAt: number): ReadonlySet<string> => {
    snapshot = new Set(domains);
    loadedAt = fetchedAt;
    return snapshot;
  };

  const health = (): PhishingFeedHealth => {
    const age = loadedAt === null ? null : Math.max(0, now() - loadedAt);
    return {
      ageHours: age === null ? null : Math.floor(age / HOUR_MS),
      cacheWriteFailed: writeFailed,
      consecutiveFailures: failures,
      domains: snapshot.size,
      stale: age === null || age > PHISHING_FEED_STALE_AFTER_MS,
    };
  };

  // Never throws: a non-ok status, a transport error, an over-budget body, an
  // exchange that outlives its deadline, or a malformed payload all resolve to
  // null so the caller keeps the cached snapshot instead of regressing.
  const fetchDomains = async (): Promise<readonly string[] | null> => {
    try {
      return parsePhishingFeed(
        await fetchBoundedJson(fetch, source, HTTP_BODY_LIMITS.phishingFeed),
      );
    } catch {
      return null;
    }
  };

  // A list dated after the clock (it moved back) has no known age, so it is not
  // fresh.
  const isFresh = (at: number | null, currentTime: number): at is number =>
    at !== null && at <= currentTime && currentTime - at < ttlMs;

  // Persisting is best effort (the list is live either way) but a failure is
  // recorded, not swallowed.
  const persist = async (domains: readonly string[], fetchedAt: number): Promise<void> => {
    try {
      await writePhishingCache(store, { domains, fetchedAt, source });
      writeFailed = false;
    } catch {
      writeFailed = true;
    }
  };

  return {
    blockedDomains: () => snapshot,
    cacheWriteFailed: () => writeFailed,
    health,
    async refresh() {
      const currentTime = now();
      const cache = await readPhishingCache(store, source, currentTime);
      // A failed write leaves an older list in the cache: it must not replace the
      // one in use.
      const promoted = cache !== null && (loadedAt === null || cache.fetchedAt >= loadedAt);
      if (promoted) {
        // Promote the last good list into memory before any network work, so a
        // slow or failing fetch still leaves the cached protection in place.
        setSnapshot(cache.domains, cache.fetchedAt);
      }
      if (isFresh(loadedAt, currentTime)) {
        if (writeFailed && !promoted) {
          await persist([...snapshot], loadedAt);
        }
        return snapshot;
      }
      const fetched = await fetchDomains();
      if (fetched === null) {
        // Unreachable or malformed: keep the snapshot (or the empty set,
        // with the bundled baseline list still enforced by isBlockedOrigin).
        failures += 1;
        return snapshot;
      }
      failures = 0;
      const fetchedAt = now();
      await persist(fetched, fetchedAt);
      return setSnapshot(fetched, fetchedAt);
    },
  };
};
