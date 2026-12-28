/**
 * A fetched list whose cache write failed is newer than the cache. A later
 * refresh must not put the older cached list back in use: sites only on the
 * newer list would stop being blocked while the source is unreachable.
 */
import { describe, expect, test } from "bun:test";
import { createPhishingFeed } from "@bramble/permissions/phishing-feed";
import { createMemoryStore, type KeyValueStore } from "@bramble/store/kv";

const HOUR = 60 * 60 * 1000;
const TTL = 6 * HOUR;

// Feeds over one store, whose writes, source and clock the test controls.
const harness = () => {
  const memory = createMemoryStore();
  const state = { fetches: 0, full: false, list: ["old.com"] as string[] | null, time: 0 };
  const store: KeyValueStore = {
    ...memory,
    set: async (key, value) => {
      if (state.full) throw new Error("quota");
      await memory.set(key, value);
    },
  };
  const make = () =>
    createPhishingFeed({
      fetch: async () => {
        state.fetches += 1;
        if (state.list === null) throw new Error("unreachable");
        const body = { blocklist: state.list };
        return { json: async () => body, ok: true };
      },
      now: () => state.time,
      store,
      ttlMs: TTL,
    });
  return { make, state };
};

// `old.com` cached at 0, `new.com` fetched at the TTL and in use, its cache
// write refused, and the source unreachable from then on.
const newerThanItsCache = async () => {
  const { make, state } = harness();
  const feed = make();
  await feed.refresh();
  Object.assign(state, { full: true, list: ["new.com"], time: TTL });
  await feed.refresh();
  expect([...feed.blockedDomains()]).toEqual(["new.com"]);
  Object.assign(state, { fetches: 0, list: null });
  return { feed, make, state };
};

describe("phishing feed with a list newer than its cache", () => {
  test("an older cache never replaces the list in use", async () => {
    const { feed, state } = await newerThanItsCache();
    state.time = 2 * TTL;
    expect([...(await feed.refresh())]).toEqual(["new.com"]);
    expect([...feed.blockedDomains()]).toEqual(["new.com"]);
    expect(state.fetches).toBe(1);
    expect(feed.health()).toMatchObject({
      ageHours: 6,
      cacheWriteFailed: true,
      consecutiveFailures: 1,
    });
  });

  test("a fresh list is not fetched again, and its failed write is retried", async () => {
    const { feed, make, state } = await newerThanItsCache();
    state.time = TTL + HOUR;
    await feed.refresh();
    expect(feed.cacheWriteFailed()).toBe(true);
    state.full = false;
    await feed.refresh();
    expect(feed.health()).toMatchObject({ ageHours: 1, cacheWriteFailed: false });
    // The cache holds the list under the time it was fetched, not of the retry.
    const restarted = make();
    await restarted.refresh();
    expect([...restarted.blockedDomains()]).toEqual(["new.com"]);
    expect(restarted.health().ageHours).toBe(1);
    expect(state.fetches).toBe(0);
  });

  test("a clock moved back fetches and keeps the list in use", async () => {
    const { feed, make, state } = await newerThanItsCache();
    Object.assign(state, { full: false, time: TTL - HOUR });
    await feed.refresh();
    expect(state.fetches).toBe(1);
    expect([...feed.blockedDomains()]).toEqual(["new.com"]);
    // The readable cache was not overwritten with one dated ahead of the clock.
    const restarted = make();
    await restarted.refresh();
    expect([...restarted.blockedDomains()]).toEqual(["old.com"]);
    // One good fetch dates the list by the new clock.
    state.list = ["next.com"];
    await feed.refresh();
    await feed.refresh();
    expect([...feed.blockedDomains()]).toEqual(["next.com"]);
    expect(state.fetches).toBe(2);
  });

  test("a newer cache replaces an older list in use", async () => {
    const { make, state } = harness();
    const feed = make();
    await feed.refresh();
    Object.assign(state, { list: ["new.com"], time: TTL });
    await make().refresh();
    Object.assign(state, { fetches: 0, time: TTL + HOUR });
    await feed.refresh();
    expect([...feed.blockedDomains()]).toEqual(["new.com"]);
    expect(feed.health().ageHours).toBe(1);
    expect(state.fetches).toBe(0);
  });
});
