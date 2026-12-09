import assert from "node:assert/strict";
import test from "node:test";
import { createController } from "../extension/controller.js";

function fixture(overrides = {}, apiOverride = {}, clock = () => new Date(2026, 11, 9, 12).getTime()) {
  const state = { settings: { model: "test" }, apiKey: "private-key", ...overrides };
  const storage = {
    get: async () => structuredClone(state),
    set: async update => Object.assign(state, structuredClone(update))
  };
  let calls = 0;
  const api = {
    classifyPost: async () => {
      calls += 1;
      assert.ok(state.usage.requests > 0, "record request attempts before calling API");
      return { scores: { doom: 0.9, antis: 0.1 }, tokens: 55 };
    },
    listModels: async () => [],
    ...apiOverride
  };
  const handle = createController(storage, api, clock);
  const classify = title => handle({ type: "classify", post: { title, subreddit: "accelerate" } });
  return { handle, state, storage, classify, calls: () => calls };
}

test("concurrent tabs share cache and usage statistics", async () => {
  const f = fixture();
  const responses = await Promise.all(["A", "A", "B", "C"].map(f.classify));
  assert.equal(f.calls(), 3);
  assert.equal(f.state.usage.requests, 3);
  assert.equal(f.state.usage.tokens, 165);
  assert.equal(responses[0].scores.doom, 0.9);
  assert.deepEqual(responses[1].scores, responses[0].scores);
  assert.equal(responses[3].scores.doom, 0.9);
  const restarted = createController(f.storage, { classifyPost: () => assert.fail("cache survives restart") }, () => new Date(2026, 11, 9, 15).getTime());
  assert.ok((await restarted({ type: "classify", post: { title: "A", subreddit: "accelerate" } })).scores);
});

test("legacy request limits do not block inference after upgrading", async () => {
  const f = fixture({
    settings: { model: "test", dailyLimit: 1 },
    usage: { date: "2026-12-09", requests: 5000, tokens: 250000 }
  });
  assert.ok((await f.classify("New post")).scores);
  assert.equal(f.calls(), 1);
  assert.equal(f.state.usage.requests, 5001);
});

test("disabled, missing-key, disabled categories and unconfigured subreddits cost nothing", async () => {
  for (const overrides of [
    { settings: { enabled: false, model: "test" } },
    { apiKey: "" },
    { settings: { model: "test", hideDoom: false, hideAntis: false } },
    { settings: { model: "test", subreddits: ["other"] } }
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
    classifyPost: async () => {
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
  assert.ok((await f.classify("B")).scores);
  assert.equal(f.state.usage.requests, 2);
  now = new Date(2026, 11, 10, 0, 1).getTime();
  assert.ok((await f.classify("C")).scores);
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

test("threshold changes reuse scores, but model changes trigger fresh classification", async () => {
  const f = fixture();
  await f.classify("A");
  await f.handle({ type: "save", settings: { model: "test", threshold: 0.99 } }, true);
  await f.classify("A");
  assert.equal(f.calls(), 1);
  await f.handle({ type: "save", settings: { model: "different" } }, true);
  await f.classify("A");
  assert.equal(f.calls(), 2);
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
  const cache = Object.fromEntries(Array.from({ length: 3000 }, (_, index) => [`entry${index}`, { doom: 0, antis: 0 }]));
  const f = fixture({ cache });
  await f.classify("new");
  assert.equal(Object.keys(f.state.cache).length, 3000);
  assert.equal(f.state.cache.entry0, undefined);
  assert.ok((await f.classify("new")).scores);
  assert.equal(f.calls(), 1);
});

test("flag statistics deduplicate across concurrent tabs, reasons, cache clears and worker restarts", async () => {
  const f = fixture();
  const report = (id, kind) => ({ type: "flagged", id, kind, subreddit: "accelerate" });
  await Promise.all([
    report("t3_a", "doom"), report("t3_a", "antis"),
    report("t3_b", "antis"), report("t3_c", "score")
  ].map(message => f.handle(message)));
  const summary = (await f.handle({ type: "stats" }, true)).flagged;
  assert.deepEqual(summary.today, { all: 3, doom: 1, antis: 1, score: 1 });
  assert.deepEqual(summary.total, summary.today);
  assert.equal(summary.seen, undefined, "deduplication IDs stay private");
  await f.handle({ type: "clear-cache" }, true);
  const restarted = createController(f.storage, {}, () => new Date(2026, 11, 9, 15).getTime());
  await restarted(report("t3_a", "doom"));
  assert.equal((await restarted({ type: "settings" }, true)).flagged.today.all, 3);
  assert.equal(f.calls(), 0, "counting does not call the model");
});

test("today's flags reset at local midnight while all-time flags persist", async () => {
  let now = new Date(2026, 11, 9, 23, 59).getTime();
  const f = fixture({}, {}, () => now);
  const report = { type: "flagged", id: "t3_a", kind: "score", subreddit: "other" };
  await f.handle(report);
  now = new Date(2026, 11, 10, 0, 1).getTime();
  let summary = (await f.handle({ type: "stats" }, true)).flagged;
  assert.equal(summary.today.all, 0);
  assert.equal(summary.total.all, 1);
  await f.handle(report);
  summary = (await f.handle({ type: "stats" }, true)).flagged;
  assert.equal(summary.today.score, 1);
  assert.equal(summary.total.score, 2, "the same post can count on another day");
});

test("invalid and no-longer-enabled flags do not affect statistics", async () => {
  const f = fixture({ settings: { hideDoom: false } });
  for (const report of [
    { id: "t3_a", kind: "doom", subreddit: "accelerate" },
    { id: "t3_a", kind: "antis", subreddit: "other" },
    { id: "invalid", kind: "score" },
    { id: "t3_a", kind: "__proto__" }
  ]) assert.equal((await f.handle({ type: "flagged", ...report })).skipped, true);
  await f.handle({ type: "save", settings: { enabled: false } }, true);
  assert.equal((await f.handle({ type: "flagged", id: "t3_b", kind: "score" })).skipped, true);
  assert.equal((await f.handle({ type: "stats" }, true)).flagged.total.all, 0);
});

test("review history records bounded text, model context and valid probabilities once per post per day", async () => {
  const f = fixture();
  const report = {
    type: "flagged", id: "t3_a", kind: "doom", subreddit: "accelerate",
    title: "x".repeat(500), body: "y".repeat(800), probability: 0.9,
    scores: { doom: 0.9, antis: 0.2 }, voteScore: 12, mode: "tag"
  };
  await Promise.all([f.handle(report), f.handle({ ...report, title: "duplicate from another tab" })]);
  const history = (await f.handle({ type: "stats" }, true)).recentFlags;
  assert.equal(history.length, 1);
  assert.equal(history[0].title.length, 300);
  assert.equal(history[0].body.length, 500);
  assert.deepEqual(history[0].scores, { doom: 0.9, antis: 0.2 });
  assert.equal(history[0].model, "test");
  assert.equal(history[0].threshold, 0.7);
  assert.equal(history[0].mode, "tag");
  assert.equal(f.calls(), 0, "review logging never calls Venice");
});

test("review history retains only the latest 100 entries without discarding lifetime counts", async () => {
  const f = fixture();
  for (let index = 0; index < 102; index += 1) {
    await f.handle({ type: "flagged", id: `t3_${index}`, kind: "score", title: `Post ${index}`, scores: { doom: 1, antis: 1 } });
  }
  const result = await f.handle({ type: "settings" }, true);
  assert.equal(result.recentFlags.length, 100);
  assert.equal(result.recentFlags[0].title, "Post 101");
  assert.equal(result.recentFlags.at(-1).title, "Post 2");
  assert.equal(result.recentFlags[0].scores, null, "vote rule does not claim an AI judgment");
  assert.equal(result.recentFlags[0].model, "");
  assert.equal(result.flagged.total.all, 102);
});

test("clearing review history preserves counters, deduplication and classification cache", async () => {
  const f = fixture();
  const report = { type: "flagged", id: "t3_a", kind: "doom", title: "Post A", subreddit: "accelerate" };
  await f.classify("A");
  await f.handle(report);
  await f.handle({ type: "clear-history" }, true);
  assert.deepEqual((await f.handle({ type: "stats" }, true)).recentFlags, []);
  assert.ok((await f.classify("A")).scores);
  assert.equal(f.calls(), 1, "cache is untouched");
  await f.handle(report);
  const result = await f.handle({ type: "stats" }, true);
  assert.equal(result.recentFlags.length, 1, "a revisited post can enter the cleared review list");
  assert.equal(result.flagged.total.all, 1, "review logging never recounts an existing daily flag");
});

test("existing daily flags can gain review details without being counted again", async () => {
  const f = fixture();
  const report = { type: "flagged", id: "t3_a", kind: "doom", subreddit: "accelerate" };
  await f.handle(report); // An older content script reported only a counter.
  await f.handle({ ...report, title: "Reviewable post", probability: 2, scores: { doom: "0.9", antis: -1 } });
  const restarted = createController(f.storage, {}, () => new Date(2026, 11, 9, 15).getTime());
  const result = await restarted({ type: "stats" }, true);
  assert.equal(result.flagged.total.all, 1);
  assert.equal(result.recentFlags[0].title, "Reviewable post");
  assert.equal(result.recentFlags[0].probability, null);
  assert.deepEqual(result.recentFlags[0].scores, { doom: null, antis: null });
});
