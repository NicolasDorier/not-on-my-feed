import assert from "node:assert/strict";
import test from "node:test";
import { createController } from "../extension/controller.js";
import { cacheKey, DEFAULT_POLICY, normalizeSettings } from "../extension/core.js";

function fixture(overrides = {}, apiOverride = {}, clock = () => new Date(2026, 11, 9, 12).getTime()) {
  const state = { settings: { model: "test" }, apiKey: "private-key", ...overrides };
  const storage = {
    get: async () => structuredClone(state),
    set: async update => Object.assign(state, structuredClone(update))
  };
  let calls = 0;
  const api = {
    requestDecision: async () => {
      calls += 1;
      assert.ok(state.usage.requests > 0, "record request attempts before calling API");
      return { probability: 0.9, tokens: 55 };
    },
    listModels: async () => [],
    ...apiOverride
  };
  const handle = createController(storage, api, clock);
  // Exercise compatibility with messages sent by content scripts from older versions.
  const classify = (title, voteScore = null) => handle({ type: "classify", post: { title, subreddit: "accelerate", voteScore } });
  return { handle, state, storage, classify, calls: () => calls };
}

test("current decision messages share cached probabilities and history with older tabs", async () => {
  const f = fixture({ settings: { model: "test", xPolicy: "Flag advertisements.", xThreshold: 0.8 } });
  const olderTab = await f.handle({ type: "settings", platform: "twitter" });
  assert.equal(olderTab.settings.twitterPolicy, "Flag advertisements.");
  assert.equal(olderTab.settings.twitterThreshold, 0.8);
  const post = { text: "A post", author: "example" };
  await f.handle({ type: "classify", platform: "twitter", post });
  const decision = await f.handle({ type: "request-decision", source: "x", platform: "reddit", post });
  assert.equal(decision.probability, 0.9);
  assert.equal(f.calls(), 1, "current source takes precedence and reuses the older tab's cached decision");
  await f.handle({
    type: "record-decision", source: "x", id: "tw_123",
    title: "A post", post, probability: decision.probability
  });
  await f.handle({
    type: "decision", platform: "twitter", id: "tw_123",
    title: "A post", post, probability: decision.probability
  });
  assert.equal(f.state.recentFlags.length, 1, "old and current reports refer to the same Review entry");
  assert.equal(f.state.flagStats.today.all, 1);
  assert.equal((await f.handle({ type: "stats" }, true)).flagged.scannedToday, 1);
});

test("inference runs concurrently without deduplicating misses or blocking settings and preserves every cache/usage update", { timeout: 3000 }, async () => {
  const pending = [];
  let started;
  const allStarted = new Promise(resolve => { started = resolve; });
  const f = fixture({}, { requestDecision: () => new Promise(resolve => {
    pending.push(resolve);
    if (pending.length === 4) started();
  }) });
  const responsesPromise = Promise.all(["A", "A", "B", "C"].map(title => f.classify(title)));
  await allStarted;
  assert.equal(f.state.usage.requests, 4);
  await f.handle({ type: "save", settings: { model: "test", threshold: 0.8 } }, true);
  assert.equal(f.state.settings.threshold, 0.8, "settings save does not wait for Venice");
  for (const index of [3, 1, 2, 0]) pending[index]({ probability: 0.9, tokens: 55 });
  const responses = await responsesPromise;
  assert.equal(f.state.usage.requests, 4);
  assert.equal(f.state.usage.tokens, 220);
  assert.equal(Object.keys(f.state.cache).length, 3, "concurrent cache writes are merged");
  assert.equal(responses[0].probability, 0.9);
  assert.equal(responses[1].probability, responses[0].probability);
  assert.equal(responses[3].probability, 0.9);
  const restarted = createController(f.storage, { requestDecision: () => assert.fail("cache survives restart") }, () => new Date(2026, 11, 9, 15).getTime());
  assert.equal((await restarted({ type: "classify", post: { title: "A", subreddit: "accelerate" } })).probability, 0.9);
});

test("concurrent successes and shorter failures cannot erase or shorten a shared cooldown", { timeout: 3000 }, async () => {
  const pending = [];
  let started;
  const allStarted = new Promise(resolve => { started = resolve; });
  const now = new Date(2026, 11, 9, 12).getTime();
  const f = fixture({}, { requestDecision: () => new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
    if (pending.length === 3) started();
  }) }, () => now);
  const long = f.classify("Long failure");
  const short = f.classify("Short failure");
  const success = f.classify("Success");
  await allStarted;
  pending[0].reject(Object.assign(new Error("Rate limited"), { retryMs: 120000 }));
  assert.equal((await long).retryAt, now + 120000);
  pending[1].reject(Object.assign(new Error("Another failure"), { retryMs: 60000 }));
  assert.equal((await short).retryAt, now + 120000);
  pending[2].resolve({ probability: 0.8, tokens: 55 });
  assert.equal((await success).probability, 0.8);
  assert.equal((await f.classify("New request")).retryAt, now + 120000);
  assert.equal((await f.classify("Success")).probability, 0.8, "cached decisions still work during cooldown");
  assert.equal(pending.length, 3);
});

test("a request completing after midnight cannot overwrite the next day's usage", { timeout: 3000 }, async () => {
  let now = new Date(2026, 11, 9, 23, 59).getTime();
  let finish;
  let started;
  const firstStarted = new Promise(resolve => { started = resolve; });
  const f = fixture({}, { requestDecision: post => post.title === "A"
    ? new Promise(resolve => { finish = resolve; started(); })
    : Promise.resolve({ probability: 0.9, tokens: 55 }) }, () => now);
  const first = f.classify("A");
  await firstStarted;
  now = new Date(2026, 11, 10, 0, 1).getTime();
  await f.classify("B");
  finish({ probability: 0.8, tokens: 100 });
  await first;
  assert.deepEqual(f.state.usage, { date: "2026-12-10", requests: 1, tokens: 55 });
  assert.equal(Object.keys(f.state.cache).length, 2);
});

test("legacy request limits do not block inference after upgrading", async () => {
  const f = fixture({
    settings: { model: "test", dailyLimit: 1 },
    usage: { date: "2026-12-09", requests: 5000, tokens: 250000 }
  });
  assert.equal((await f.classify("New post")).probability, 0.9);
  assert.equal(f.calls(), 1);
  assert.equal(f.state.usage.requests, 5001);
});

test("disabled, missing-key and missing-model settings cost nothing", async () => {
  for (const overrides of [
    { settings: { enabled: false, model: "test" } },
    { apiKey: "" },
    { settings: { model: "" } }
  ]) {
    const f = fixture(overrides);
    assert.equal((await f.classify("A")).skipped, true);
    assert.equal(f.calls(), 0);
  }
});

test("failed inference remains uncached and pauses all tabs without repeating charges", async () => {
  let calls = 0;
  let now = new Date(2026, 11, 9, 12).getTime();
  const f = fixture({}, {
    requestDecision: async () => {
      calls += 1;
      const error = new Error("Rate limited");
      error.retryMs = 120000;
      throw error;
    }
  }, () => now);
  const first = await f.classify("A");
  assert.equal(first.retryAt, now + 120000);
  assert.equal((await f.classify("B")).error, "Rate limited");
  assert.equal(calls, 1);
  assert.equal(f.state.usage.requests, 1);
  assert.equal(f.state.cache, undefined);
  now += 120001;
  await f.classify("A");
  assert.equal(calls, 2);
});

test("daily usage statistics reset at local midnight", async () => {
  let now = new Date(2026, 11, 9, 23, 59).getTime();
  const f = fixture({}, {}, () => now);
  await f.classify("A");
  assert.equal((await f.classify("B")).probability, 0.9);
  assert.equal(f.state.usage.requests, 2);
  now = new Date(2026, 11, 10, 0, 1).getTime();
  assert.equal((await f.classify("C")).probability, 0.9);
  assert.equal(f.state.usage.requests, 1);
});

test("settings never expose the key, and content scripts cannot modify settings or clear caches", async () => {
  const f = fixture();
  const publicSettings = await f.handle({ type: "settings" });
  assert.equal(publicSettings.hasApiKey, true);
  assert.equal(JSON.stringify(publicSettings).includes("private-key"), false);
  assert.equal(publicSettings.usage, undefined);
  assert.equal(publicSettings.flagged, undefined);
  assert.equal(publicSettings.recentFlags, undefined);
  for (const type of ["save", "models", "clear-cache", "clear-history", "stats"]) await assert.rejects(f.handle({ type }));
  const settings = (await f.handle({ type: "settings" }, true)).settings;
  await f.handle({ type: "save", settings, apiKey: "" }, true);
  assert.equal(f.state.apiKey, "private-key", "blank field retains existing key");
  await f.handle({ type: "save", settings, removeKey: true }, true);
  assert.equal(f.state.apiKey, "");
});

test("threshold changes reuse probabilities, but model and policy changes trigger fresh classification", async () => {
  const f = fixture();
  await f.classify("A");
  await f.handle({ type: "save", settings: { model: "test", threshold: 0.99 } }, true);
  await f.classify("A");
  assert.equal(f.calls(), 1);
  await f.handle({ type: "save", settings: { model: "different" } }, true);
  await f.classify("A");
  assert.equal(f.calls(), 2);
  await f.handle({ type: "save", settings: { model: "different", policy: "Flag advertisements." } }, true);
  await f.classify("A");
  assert.equal(f.calls(), 3);
});

test("model refresh uses the entered key or saved key without persisting the entered key", async () => {
  const keys = [];
  const f = fixture({}, { listModels: async key => { keys.push(key); return []; } });
  await f.handle({ type: "models" }, true);
  await f.handle({ type: "models", apiKey: "  new-key  " }, true);
  await f.handle({ type: "models", apiKey: "  " }, true);
  assert.deepEqual(keys, ["private-key", "new-key", "private-key"]);
  assert.equal(f.state.apiKey, "private-key");
});

test("cache evicts old results rather than growing past its storage bound", async () => {
  const cache = Object.fromEntries(Array.from({ length: 3000 }, (_, index) => [`entry${index}`, 0]));
  const f = fixture({ cache });
  await f.classify("new");
  assert.equal(Object.keys(f.state.cache).length, 3000);
  assert.equal(f.state.cache.entry0, undefined);
  assert.equal((await f.classify("new")).probability, 0.9);
  assert.equal(f.calls(), 1);
});

test("flag statistics deduplicate across concurrent tabs, cache clears and worker restarts", async () => {
  const f = fixture();
  const report = id => ({ type: "flagged", id, subreddit: "accelerate" });
  await Promise.all([
    report("t3_a"), report("t3_a"),
    report("t3_b"), report("t3_c")
  ].map(message => f.handle(message)));
  const summary = (await f.handle({ type: "stats" }, true)).flagged;
  assert.deepEqual(summary.today, { all: 3 });
  assert.deepEqual(summary.total, summary.today);
  assert.equal(summary.seen, undefined, "deduplication IDs stay private");
  await f.handle({ type: "clear-cache" }, true);
  const restarted = createController(f.storage, {}, () => new Date(2026, 11, 9, 15).getTime());
  await restarted(report("t3_a"));
  assert.equal((await restarted({ type: "settings" }, true)).flagged.today.all, 3);
  assert.equal(f.calls(), 0, "counting does not call the model");
});

test("today's flags reset at local midnight while all-time flags persist", async () => {
  let now = new Date(2026, 11, 9, 23, 59).getTime();
  const f = fixture({}, {}, () => now);
  const report = { type: "flagged", id: "t3_a", subreddit: "accelerate" };
  await f.handle(report);
  now = new Date(2026, 11, 10, 0, 1).getTime();
  let summary = (await f.handle({ type: "stats" }, true)).flagged;
  assert.equal(summary.today.all, 0);
  assert.equal(summary.total.all, 1);
  await f.handle(report);
  summary = (await f.handle({ type: "stats" }, true)).flagged;
  assert.equal(summary.today.all, 1);
  assert.equal(summary.total.all, 2, "the same post can count on another day");
});

test("invalid and no-longer-enabled flags do not affect statistics", async () => {
  const f = fixture();
  for (const report of [
    { id: "t3_a", kind: "score", subreddit: "accelerate" },
    { id: "invalid", kind: "ai" },
    { id: "t3_a", kind: "doom", subreddit: "accelerate" },
    { id: "t3_a", kind: "__proto__" }
  ]) assert.equal((await f.handle({ type: "flagged", ...report })).skipped, true);
  await f.handle({ type: "save", settings: { enabled: false } }, true);
  assert.equal((await f.handle({ type: "flagged", id: "t3_b", subreddit: "accelerate" })).skipped, true);
  assert.equal((await f.handle({ type: "stats" }, true)).flagged.total.all, 0);
});

test("review history records bounded text, model context and valid probabilities once per post per day", async () => {
  const f = fixture();
  const report = {
    type: "flagged", id: "t3_a", subreddit: "accelerate",
    title: "x".repeat(500), body: "y".repeat(800), probability: 0.9,
    voteScore: 12, mode: "tag"
  };
  await Promise.all([f.handle(report), f.handle({ ...report, title: "duplicate from another tab" })]);
  const history = (await f.handle({ type: "stats" }, true)).recentFlags;
  assert.equal(history.length, 1);
  assert.equal(history[0].title.length, 300);
  assert.equal(history[0].body.length, 500);
  assert.equal(history[0].probability, 0.9);
  assert.equal(history[0].voteScore, 12);
  assert.equal(history[0].policy, DEFAULT_POLICY);
  assert.equal(history[0].model, "test");
  assert.equal(history[0].threshold, 0.5);
  assert.equal(history[0].mode, "remove", "legacy display choices cannot change the removal action");
  assert.equal(f.calls(), 0, "review logging never calls Venice");
});

test("review includes kept decisions, deduplicates reloads and updates changed outcomes without inflating flags", async () => {
  let now = new Date(2026, 11, 9, 12).getTime();
  const f = fixture({}, {}, () => now);
  const report = { type: "decision", id: "t3_a", title: "Post A", subreddit: "accelerate", probability: 0.5 };
  await f.handle(report);
  let result = await f.handle({ type: "stats" }, true);
  assert.equal(result.recentFlags[0].flagged, false, "equal to threshold stays visible");
  assert.equal(result.recentFlags[0].mode, "keep");
  assert.equal(result.flagged.total.all, 0);
  now += 1000;
  await f.handle(report);
  assert.deepEqual((await f.handle({ type: "stats" }, true)).recentFlags, result.recentFlags, "reload does not change history or timestamp");
  await f.handle({ ...report, id: "t3_b", title: "Post B" });
  await f.handle({ ...report, probability: 0.9 });
  result = await f.handle({ type: "stats" }, true);
  assert.equal(result.recentFlags.length, 2);
  assert.equal(result.recentFlags[0].id, "t3_a");
  assert.equal(result.recentFlags[0].flagged, true);
  assert.equal(result.flagged.total.all, 1);
  await f.handle(report);
  await f.handle({ ...report, probability: 0.9 });
  assert.equal((await f.handle({ type: "stats" }, true)).flagged.total.all, 1);
  assert.equal(f.calls(), 0, "activity logging never calls Venice");
  for (const probability of [null, NaN, -1, 2]) {
    assert.equal((await f.handle({ ...report, probability })).skipped, true);
  }
});

test("subreddit scope is delegated to the model, not a legacy allowlist", async () => {
  const posts = [];
  const f = fixture({ settings: { model: "test", subreddits: ["accelerate"], mode: "stub" } }, {
    requestDecision: async post => {
      posts.push(post);
      return { probability: 0.9, tokens: 1 };
    }
  });
  assert.equal((await f.handle({ type: "classify", post: { title: "Outside the old scope", subreddit: "other" } })).probability, 0.9);
  await f.handle({ type: "flagged", id: "t3_other", subreddit: "other", title: "Outside the old scope", mode: "tag" });
  const result = await f.handle({ type: "stats" }, true);
  assert.equal(posts[0].subreddit, "other");
  assert.equal(result.flagged.total.all, 1);
  assert.equal(result.recentFlags[0].mode, "remove");
});

test("review history retains only the latest 100 entries without discarding lifetime counts", async () => {
  const f = fixture();
  for (let index = 0; index < 102; index += 1) {
    await f.handle({ type: "flagged", id: `t3_${index}`, subreddit: "accelerate", title: `Post ${index}`, probability: 1, voteScore: 0 });
  }
  const result = await f.handle({ type: "settings" }, true);
  assert.equal(result.recentFlags.length, 100);
  assert.equal(result.recentFlags[0].title, "Post 101");
  assert.equal(result.recentFlags.at(-1).title, "Post 2");
  assert.equal(result.recentFlags[0].probability, 1);
  assert.equal(result.recentFlags[0].policy, DEFAULT_POLICY);
  assert.equal(result.recentFlags[0].model, "test");
  assert.equal(result.flagged.total.all, 102);
  assert.equal(result.flagged.scannedToday, 102, "scan counts are not limited by retained history");
});

test("scanned today includes kept and flagged posts once across sites, repeats and local midnight", async () => {
  let now = new Date(2026, 11, 9, 23, 59).getTime();
  const f = fixture({}, {}, () => now);
  const kept = { type: "decision", id: "t3_a", title: "Kept", probability: 0.1 };
  const flag = { ...kept, source: "x", id: "tw_123", title: "Flagged", probability: 0.9 };
  await Promise.all([kept, kept, flag, flag].map(message => f.handle(message)));
  let stats = (await f.handle({ type: "stats" }, true)).flagged;
  assert.equal(stats.scannedToday, 2);
  assert.equal(stats.today.all, 1);
  await f.handle({ ...kept, probability: 0.9 });
  stats = (await f.handle({ type: "stats" }, true)).flagged;
  assert.equal(stats.scannedToday, 2, "a changed decision does not scan a new post");
  assert.equal(stats.today.all, 2);
  await f.handle({ type: "clear-history" }, true);
  await f.handle(kept);
  assert.equal((await f.handle({ type: "stats" }, true)).flagged.scannedToday, 2);
  now = new Date(2026, 11, 10, 0, 1).getTime();
  stats = (await f.handle({ type: "stats" }, true)).flagged;
  assert.equal(stats.scannedToday, 0);
  assert.equal(stats.today.all, 0);
  await f.handle(kept);
  assert.equal((await f.handle({ type: "stats" }, true)).flagged.scannedToday, 1);
  assert.equal((await f.handle({ type: "stats" }, true)).flagged.today.all, 0);
});

test("scan counters seed existing daily flags and retained kept activity without counting failures", async () => {
  const f = fixture({
    flagStats: { date: "2026-12-09", today: { all: 1 }, total: { all: 8 }, seen: { t3_a: true } },
    recentFlags: [
      { id: "t3_a", date: "2026-12-09" },
      { id: "t3_b", date: "2026-12-09", flagged: false },
      { id: "t3_c", date: "2026-12-08", flagged: false }
    ]
  }, { requestDecision: async () => { throw new Error("Failed"); } });
  assert.equal((await f.handle({ type: "stats" }, true)).flagged.scannedToday, 2);
  await f.classify("Failed inference");
  await f.handle({ type: "decision", id: "t3_invalid", title: "Invalid", probability: null });
  await f.handle({ type: "clear-history" }, true);
  const restarted = createController(f.storage, {}, () => new Date(2026, 11, 9, 12).getTime());
  const result = await f.handle({ type: "stats" }, true);
  assert.equal(result.flagged.scannedToday, 2, "clearing history preserves seeded counters");
  assert.equal(result.flagged.total.all, 8);
  assert.equal((await restarted({ type: "stats" }, true)).flagged.scannedToday, 2);
  assert.equal((await restarted({ type: "settings" }, true)).flagged.total.all, 8);
});

test("clearing review history preserves counters, deduplication and classification cache", async () => {
  const f = fixture();
  const report = { type: "flagged", id: "t3_a", title: "Post A", subreddit: "accelerate" };
  await f.classify("A");
  await f.handle(report);
  await f.handle({ type: "clear-history" }, true);
  assert.deepEqual((await f.handle({ type: "stats" }, true)).recentFlags, []);
  assert.equal((await f.classify("A")).probability, 0.9);
  assert.equal(f.calls(), 1, "cache is untouched");
  await f.handle(report);
  const result = await f.handle({ type: "stats" }, true);
  assert.equal(result.recentFlags.length, 1, "a revisited post can enter the cleared review list");
  assert.equal(result.flagged.total.all, 1, "review logging never recounts an existing daily flag");
});

test("existing daily flags can gain review details without being counted again", async () => {
  const f = fixture();
  const report = { type: "flagged", id: "t3_a", subreddit: "accelerate" };
  await f.handle(report); // An older content script reported only a counter.
  await f.handle({ ...report, title: "Reviewable post", probability: 2 });
  const restarted = createController(f.storage, {}, () => new Date(2026, 11, 9, 15).getTime());
  const result = await restarted({ type: "stats" }, true);
  assert.equal(result.flagged.total.all, 1);
  assert.equal(result.recentFlags[0].title, "Reviewable post");
  assert.equal(result.recentFlags[0].probability, null);
});

test("zero probability is cached, not mistaken for a cache miss", async () => {
  let calls = 0;
  const f = fixture({}, { requestDecision: async () => { calls += 1; return { probability: 0, tokens: 1 }; } });
  assert.equal((await f.classify("A")).probability, 0);
  assert.equal((await f.classify("A")).probability, 0);
  assert.equal(calls, 1);
});

test("upgrading preserves old history, totals, daily deduplication and saved thresholds without reusing category scores", async () => {
  const post = { title: "A", subreddit: "accelerate" };
  const f = fixture({
    settings: { model: "test", threshold: 0.7, hideDoom: true, hideAntis: true },
    flagStats: {
      date: "2026-12-09", today: { all: 2, doom: 1, antis: 1, score: 0 },
      total: { all: 12, doom: 8, antis: 3, score: 1 }, seen: { t3_a: true }
    },
    recentFlags: [{ id: "t3_a", date: "2026-12-09", kind: "doom", title: "A", probability: 0.9 }],
    cache: { oldCategoryKey: { doom: 1, antis: 1 } }
  });
  const before = await f.handle({ type: "settings" }, true);
  assert.equal(before.settings.threshold, 0.7);
  assert.equal(before.settings.policy, DEFAULT_POLICY);
  await f.classify("A");
  assert.equal(f.calls(), 1, "new request must not reuse legacy judgments");
  assert.equal(typeof f.state.cache[await cacheKey(post, "test")], "number");
  await f.handle({ type: "flagged", id: "t3_a", title: "A", subreddit: "accelerate" });
  await f.handle({ type: "save", settings: normalizeSettings(f.state.settings) }, true);
  const after = await f.handle({ type: "settings" }, true);
  assert.equal(after.flagged.today.all, 2);
  assert.equal(after.flagged.total.all, 12);
  assert.deepEqual(after.recentFlags, before.recentFlags);
  assert.equal(f.state.settings.hideDoom, undefined);
});

test("changing votes reclassifies a post, while the same vote score reuses the shared cache", async () => {
  const votes = [];
  const f = fixture({}, { requestDecision: async post => {
    votes.push(post.voteScore);
    return { probability: post.voteScore === 0 ? 1 : 0.1, tokens: 1 };
  } });
  assert.equal((await f.classify("A", 0)).probability, 1);
  assert.equal((await f.classify("A", 0)).probability, 1);
  assert.equal((await f.classify("A", 1)).probability, 0.1);
  assert.equal((await f.classify("A", null)).probability, 0.1);
  assert.deepEqual(votes, [0, 1, null]);
});

test("X uses independent policy and threshold while sharing cache and lifetime statistics", async () => {
  const received = [];
  const f = fixture({ settings: { model: "test", policy: "Reddit policy", xPolicy: "X policy", xThreshold: 0.95 } }, {
    requestDecision: async (post, settings) => {
      received.push({ post, policy: settings.policy });
      return { probability: 0.9, tokens: 1 };
    }
  });
  const x = { type: "request-decision", source: "x", post: { text: "A post", author: "Example" } };
  await Promise.all([f.classify("Reddit post"), f.handle(x), f.handle(x)]);
  assert.deepEqual(received.map(call => call.policy), ["Reddit policy", "X policy", "X policy"]);
  assert.equal(f.state.usage.requests, 3);
  const report = { type: "record-decision", source: "x", id: "tw_123", title: "A post", post: x.post, probability: 0.9 };
  await f.handle(report);
  assert.equal(f.state.recentFlags[0].flagged, false, "X threshold overrides Reddit threshold");
  assert.equal(f.state.recentFlags[0].policy, "X policy");
  await f.handle({ type: "save", settings: { ...f.state.settings, xThreshold: 0.5 } }, true);
  await f.handle(x);
  assert.equal(received.length, 3, "threshold changes reuse cached X probabilities");
  await f.handle(report);
  await f.handle({ type: "flagged", id: "t3_123", title: "Reddit post" });
  assert.equal(f.state.flagStats.total.all, 2, "platform-qualified IDs cannot collide");
  assert.equal(f.state.recentFlags.length, 2);
  assert.equal((await f.handle({ ...report, id: "t3_123" })).skipped, true);
  await f.handle({ type: "save", settings: { ...f.state.settings, twitterEnabled: false } }, true);
  assert.equal((await f.handle(x)).probability, 0.9, "obsolete source toggle cannot disable filtering");
  assert.equal((await f.classify("Reddit post")).probability, 0.9);
  await f.handle({ type: "save", settings: { ...f.state.settings, enabled: false } }, true);
  assert.equal((await f.handle(x)).skipped, true, "global toggle also disables X");
  assert.equal((await f.handle(report)).skipped, true);
});
