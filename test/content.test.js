import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { normalizeSettings } from "../extension/core.js";

const source = await readFile(new URL("../extension/reddit.js", import.meta.url), "utf8")
  + "\n" + await readFile(new URL("../extension/content.js", import.meta.url), "utf8");
const modern = (id = "a", subreddit = "accelerate", score = 10) =>
  `<article><shreddit-post id="t3_${id}" subreddit-name="${subreddit}" post-title="Post ${id}"${score === null ? "" : ` score="${score}"`}><div slot="text-body">Body ${id}</div></shreddit-post></article><hr>`;
const old = `<div class="thing link" data-fullname="t3_old" data-subreddit="accelerate" data-score="10"><a class="title">Old post</a><div class="expando"><div class="md">Preview body</div></div></div>`;

async function until(check) {
  const end = Date.now() + 4000;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(check(), "condition did not become true");
}

function fixture(t, html, settings = {}, classify = async () => ({ probability: 0.9 }), pathname = "/r/accelerate/") {
  const dom = new JSDOM(html, { url: `https://www.reddit.com${pathname}`, runScripts: "outside-only" });
  t.after(() => dom.window.close());
  let current = normalizeSettings({ model: "test", ...settings });
  const calls = [];
  const reports = [];
  let onMessage;
  dom.window.chrome = {
    runtime: {
      sendMessage: async message => {
        if (message.type === "settings") return { ok: true, settings: current, hasApiKey: true };
        if (message.type === "record-decision") {
          reports.push(message);
          return { ok: true };
        }
        assert.equal(message.type, "request-decision");
        assert.equal(message.source, "reddit");
        calls.push(message.post);
        return { ok: true, ...await classify(message.post) };
      },
      onMessage: { addListener: listener => { onMessage = listener; } }
    }
  };
  dom.window.eval(source);
  return {
    dom, calls, reports,
    document: dom.window.document,
    settings: update => {
      current = normalizeSettings({ ...current, ...update });
      onMessage({ type: "settings-changed" });
    }
  };
}

test("modern and old Reddit posts are classified from title, body and vote score", async t => {
  const f = fixture(t, modern() + old);
  await until(() => f.document.querySelectorAll(".venice-post--hidden").length === 3);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].body, "Body a");
  assert.equal(f.calls[1].body, "Preview body");
  assert.deepEqual(f.calls.map(post => post.voteScore), [10, 10]);
  assert.equal(f.document.querySelectorAll(".venice-post--hidden").length, 3, "two posts and a divider hidden");
  assert.equal(f.document.querySelector("button"), null, "removed posts have no Show or Keep visible control");
});

test("zero-score posts use the model and are reclassified when their score changes", async t => {
  const f = fixture(t, modern("a", "accelerate", 0), {}, async post => ({ probability: post.voteScore <= 0 ? 0.9 : 0.1 }));
  await until(() => f.document.querySelector(".venice-post--hidden"));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].voteScore, 0);
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].probability, 0.9);
  assert.equal(f.reports[0].voteScore, 0);
  f.document.querySelector("shreddit-post").setAttribute("score", "1");
  await until(() => f.calls.length === 2 && !f.document.querySelector(".venice-post--hidden"));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  await until(() => f.reports.length === 2);
  assert.equal(f.reports[1].probability, 0.1, "a newly kept post updates review activity");
  assert.equal(f.calls[1].voteScore, 1);
  f.document.querySelector("shreddit-post").setAttribute("score", "0");
  await until(() => f.reports.length === 3);
  assert.equal(f.reports[2].probability, 0.9, "returning to a cached decision updates activity again");
  assert.equal(f.calls.length, 2);
});

test("posts in the same feed classify concurrently and a slow request does not delay other decisions", async t => {
  let finish;
  const f = fixture(t, modern("a") + modern("b"), {}, post => post.title === "Post a"
    ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ probability: 0.9 }));
  await until(() => f.reports.some(report => report.id === "t3_b"));
  assert.equal(f.calls.length, 2);
  assert.equal(f.document.querySelector("article").classList.contains("venice-post--hidden"), false);
  assert.equal(f.document.querySelectorAll("article")[1].classList.contains("venice-post--hidden"), true);
  f.document.body.append(f.document.createElement("div"));
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(f.calls.length, 2, "rescans do not restart an already-pending post");
  finish({ probability: 0.1 });
  await until(() => f.reports.some(report => report.id === "t3_a"));
});

test("opened posts are never hidden, including zero-score permalinks without trailing slash", async t => {
  const f = fixture(t, modern("a", "accelerate", 0) + modern("b"), {}, undefined, "/r/accelerate/comments/a");
  await until(() => f.calls.length === 1 && f.document.querySelector(".venice-post--hidden"));
  assert.equal(f.calls[0].title, "Post b");
  assert.equal(f.document.querySelector("article").classList.contains("venice-post--hidden"), false);
});

test("all subreddits reach the model, including unknown vote scores", async t => {
  const f = fixture(t, modern("a", "other", 0) + modern("b", "accelerate", null), {}, async () => ({ probability: 0.2 }));
  await until(() => f.calls.length === 2);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(f.calls[0].subreddit, "other");
  assert.equal(f.calls[0].voteScore, 0);
  assert.equal(f.calls[1].voteScore, null);
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
});

test("threshold and enabled changes restore posts correctly", async t => {
  const f = fixture(t, modern(), {}, async () => ({ probability: 0.9 }));
  await until(() => f.document.querySelector(".venice-post--hidden"));
  f.settings({ threshold: 0.99 });
  await until(() => !f.document.querySelector(".venice-post--hidden"));
  f.settings({ threshold: 0.7 });
  await until(() => f.document.querySelector(".venice-post--hidden"));
  f.settings({ enabled: false });
  await until(() => !f.document.querySelector(".venice-post--hidden"));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
});

test("infinite-scroll additions below the threshold stay visible", async t => {
  const f = fixture(t, modern("a", "accelerate", 0), {}, async () => ({ probability: 0.1 }));
  await until(() => f.calls.length === 1);
  f.document.body.insertAdjacentHTML("beforeend", modern("b"));
  await until(() => f.calls.length === 2);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  assert.equal(f.reports.length, 2, "kept posts are reported for review");
  assert.ok(f.reports.every(report => report.probability === 0.1));
});

test("API failures leave posts visible and do not form an immediate retry loop", async t => {
  const f = fixture(t, modern("a", "accelerate", 0), {}, async () => ({ error: "Rate limited", retryAt: Date.now() + 60000 }));
  await until(() => f.calls.length === 1);
  f.document.body.append(f.document.createElement("div"));
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(f.calls.length, 1);
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  assert.equal(f.reports.length, 0, "API failures are not counted as flags");
});

test("in-flight decisions cannot hide posts after filtering is disabled", async t => {
  let resolve;
  const f = fixture(t, modern(), {}, () => new Promise(done => { resolve = done; }));
  await until(() => resolve);
  f.settings({ enabled: false });
  resolve({ probability: 1 });
  await new Promise(done => setTimeout(done, 350));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  assert.equal(f.reports.length, 0, "stale decisions are not reported");
});

test("legacy tag mode cannot keep a flagged post visible, and removals are recorded for review", async t => {
  const f = fixture(t, modern(), { mode: "tag" }, async () => ({ probability: 0.95 }));
  await until(() => f.reports.length === 1);
  assert.equal(f.document.querySelector("article").classList.contains("venice-post--hidden"), true);
  assert.equal(f.document.querySelector("button"), null);
  assert.equal(f.reports[0].title, "Post a");
  assert.equal(f.reports[0].body, "Body a");
  assert.equal(f.reports[0].voteScore, 10);
  assert.equal(f.reports[0].probability, 0.95);
  f.document.body.append(f.document.createElement("div"));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(f.reports.length, 1);
});

test("an in-flight decision for an old vote score cannot flag the current post", async t => {
  let resolve;
  const f = fixture(t, modern("a", "accelerate", 0), {}, post => post.voteScore === 0
    ? new Promise(done => { resolve = done; }) : Promise.resolve({ probability: 0.1 }));
  await until(() => resolve);
  f.document.querySelector("shreddit-post").setAttribute("score", "1");
  resolve({ probability: 1 });
  await until(() => f.calls.length === 2);
  await new Promise(done => setTimeout(done, 250));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].voteScore, 1);
  assert.equal(f.reports[0].probability, 0.1, "only the current decision reaches review");
});

test("flagging requires a probability strictly above the threshold, including 0 and 100 percent", async t => {
  const f = fixture(t, modern(), { threshold: 0.5 }, async () => ({ probability: 0.5 }));
  await until(() => f.calls.length === 1);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null, "equality does not flag");
  f.settings({ threshold: 0.49 });
  await until(() => f.document.querySelector(".venice-post--hidden"));
  f.settings({ threshold: 1 });
  await until(() => !f.document.querySelector(".venice-post--hidden"));
  f.settings({ threshold: 0 });
  await until(() => f.document.querySelector(".venice-post--hidden"));
});
