import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { normalizeSettings } from "../extension/core.js";

const source = await readFile(new URL("../extension/content.js", import.meta.url), "utf8");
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

function fixture(t, html, settings = {}, classify = async () => ({ scores: { doom: 0.9, antis: 0.1 } }), pathname = "/r/accelerate/") {
  const dom = new JSDOM(html, { url: `https://www.reddit.com${pathname}`, runScripts: "outside-only" });
  t.after(() => dom.window.close());
  let current = normalizeSettings({ model: "test", mode: "stub", ...settings });
  const calls = [];
  const reports = [];
  let onMessage;
  dom.window.chrome = {
    runtime: {
      sendMessage: async message => {
        if (message.type === "settings") return { ok: true, settings: current, hasApiKey: true };
        if (message.type === "flagged") {
          reports.push(message);
          return { ok: true };
        }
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

test("modern and old Reddit posts are classified from title and body", async t => {
  const f = fixture(t, modern() + old);
  await until(() => f.document.querySelectorAll(".venice-filter").length === 2);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].body, "Body a");
  assert.equal(f.calls[1].body, "Preview body");
  assert.equal(f.document.querySelectorAll(".venice-post--hidden").length, 3, "two posts and a divider hidden");
  f.document.querySelector(".venice-filter__show").click();
  assert.equal(f.document.querySelector("article").classList.contains("venice-post--hidden"), false);
  assert.equal(f.document.querySelector("hr").classList.contains("venice-post--hidden"), false);
});

test("score rule applies everywhere without API calls, and rescans when voted back up", async t => {
  const f = fixture(t, modern("a", "unrelated", 0));
  await until(() => f.document.querySelector(".venice-filter"));
  assert.equal(f.calls.length, 0);
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].kind, "score");
  f.document.querySelector("shreddit-post").setAttribute("score", "1");
  await until(() => !f.document.querySelector(".venice-filter"));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  assert.equal(f.reports.length, 1, "mode and settings changes do not report the same post repeatedly");
  assert.equal(f.calls.length, 0);
});

test("opened posts are never hidden, including zero-score permalinks without trailing slash", async t => {
  const f = fixture(t, modern("a", "accelerate", 0) + modern("b"), {}, undefined, "/r/accelerate/comments/a");
  await until(() => f.calls.length === 1 && f.document.querySelector(".venice-filter"));
  assert.equal(f.calls[0].title, "Post b");
  assert.equal(f.document.querySelector("article").classList.contains("venice-post--hidden"), false);
});

test("unknown scores and non-target subreddits are not silently treated as downvoted", async t => {
  const f = fixture(t, modern("a", "other", null) + modern("b", "accelerate", null), {}, async () => ({ scores: { doom: 0.1, antis: 0.2 } }));
  await until(() => f.calls.length === 1);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(f.calls[0].title, "Post b");
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
});

test("mode, threshold, subreddit and enabled changes restore posts correctly", async t => {
  const f = fixture(t, modern());
  await until(() => f.document.querySelector(".venice-filter"));
  f.settings({ mode: "tag" });
  await until(() => f.document.querySelector(".venice-post--tagged"));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  f.settings({ threshold: 0.99 });
  await until(() => !f.document.querySelector(".venice-filter"));
  f.settings({ threshold: 0.7, mode: "remove" });
  await until(() => f.document.querySelector(".venice-post--hidden"));
  f.settings({ subreddits: ["other"] });
  await until(() => !f.document.querySelector(".venice-post--hidden"));
  f.settings({ subreddits: ["accelerate"], mode: "stub" });
  await until(() => f.document.querySelector(".venice-filter"));
  f.settings({ enabled: false });
  await until(() => !f.document.querySelector(".venice-filter"));
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
});

test("infinite-scroll additions are classified; disabled categories do not hide", async t => {
  const f = fixture(t, modern(), { hideDoom: false }, async () => ({ scores: { doom: 0.99, antis: 0.1 } }));
  await until(() => f.calls.length === 1);
  f.document.body.insertAdjacentHTML("beforeend", modern("b"));
  await until(() => f.calls.length === 2);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(f.document.querySelector(".venice-filter"), null);
  assert.equal(f.reports.length, 0, "unflagged posts are not counted");
});

test("API failures leave posts visible and do not form an immediate retry loop", async t => {
  const f = fixture(t, modern(), {}, async () => ({ error: "Rate limited", retryAt: Date.now() + 60000 }));
  await until(() => f.calls.length === 1);
  f.document.body.append(f.document.createElement("div"));
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(f.calls.length, 1);
  assert.equal(f.document.querySelector(".venice-filter"), null);
  assert.equal(f.reports.length, 0, "API failures are not counted as flags");
});

test("in-flight decisions cannot hide posts after filtering is disabled", async t => {
  let resolve;
  const f = fixture(t, modern(), {}, () => new Promise(done => { resolve = done; }));
  await until(() => resolve);
  f.settings({ enabled: false });
  resolve({ scores: { doom: 1, antis: 1 } });
  await new Promise(done => setTimeout(done, 350));
  assert.equal(f.document.querySelector(".venice-filter"), null);
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  assert.equal(f.reports.length, 0, "stale decisions are not reported");
});

test("tag-only reports the strongest reason and the visible post details for local review", async t => {
  const f = fixture(t, modern(), { mode: "tag" }, async () => ({ scores: { doom: 0.8, antis: 0.95 } }));
  await until(() => f.reports.length === 1);
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
  assert.equal(f.reports[0].kind, "antis");
  assert.equal(f.reports[0].title, "Post a");
  assert.equal(f.reports[0].body, "Body a");
  assert.equal(f.reports[0].probability, 0.95);
  assert.equal(f.reports[0].scores.doom, 0.8);
  assert.equal(f.reports[0].mode, "tag");
  f.document.body.append(f.document.createElement("div"));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(f.reports.length, 1);
});
