import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { normalizeSettings } from "../extension/core.js";
import { createController } from "../extension/controller.js";

const contentScripts = await readFile(new URL("../extension/x.js", import.meta.url), "utf8")
  + "\n" + await readFile(new URL("../extension/content.js", import.meta.url), "utf8");

// Stable attributes from the supplied live HTML; no generated CSS classes.
const tweet = (id = "101", body = "A new model!", extra = "") => `<article data-testid="tweet">
  <div data-testid="User-Name"><a href="/Example">Example</a>
    <a href="/Example/status/${id}"><time datetime="2026-12-09T00:00:00Z">1h</time></a>
  </div>
  <div data-testid="tweetText">${body}</div>${extra}
  <button data-testid="like" aria-label="0 Likes. Like"></button>
</article>`;
const quote = `<div role="link" tabindex="0">
  <div data-testid="User-Name"><a href="/Quoted">Quoted author</a>
    <a href="/Quoted/status/999"><time>2h</time></a>
  </div><div data-testid="tweetText">Quoted text</div>
</div>`;

async function until(check) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(check(), "condition did not become true");
}

function fixture(t, html, classify = async () => ({ probability: 0.9, tokens: 1 }), path = "/home", settings = {}) {
  const dom = new JSDOM(html, { url: `https://x.com${path}`, runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const state = { settings: normalizeSettings({ model: "test", ...settings }), apiKey: "synthetic-key" };
  const calls = [];
  const handle = createController({
    get: async () => structuredClone(state),
    set: async update => Object.assign(state, structuredClone(update))
  }, {
    requestDecision: async (post, settings) => {
      calls.push({ post, settings });
      return classify(post);
    }
  });
  let onMessage;
  dom.window.chrome = { runtime: {
    sendMessage: async message => ({ ok: true, ...await handle(message) }),
    onMessage: { addListener: listener => { onMessage = listener; } }
  } };
  dom.window.eval(contentScripts);
  return {
    dom, state, calls, document: dom.window.document,
    stats: async () => (await handle({ type: "stats" }, true)).stats,
    settings: async update => {
      await handle({ type: "save", settings: { ...state.settings, ...update } }, true);
      onMessage({ type: "settings-changed" });
    }
  };
}

test("X uses original timestamp, visible text and emoji, not interface text or engagement", async t => {
  const f = fixture(t, tweet("2130323117708923363", '<a href="/grok">@grok</a> A question <img alt="🙂">'));
  await until(() => f.state.reviewHistory?.length === 1);
  assert.deepEqual(f.calls[0].post, { text: "@grok A question 🙂", author: "Example", quotedText: "", quotedAuthor: "" });
  assert.equal(f.calls[0].settings.feed, "x");
  assert.equal(f.state.reviewHistory[0].id, "x_2130323117708923363", "large post IDs remain strings");
  assert.equal(f.state.reviewHistory[0].feed, "x");
  assert.equal(f.document.querySelector("article").classList.contains("venice-post--hidden"), true);
});

test("quote text is separate from the author's stance and the quote ID is not the outer ID", async t => {
  const f = fixture(t, tweet("101", "I disagree.", quote));
  await until(() => f.state.reviewHistory?.length === 1);
  assert.deepEqual(f.calls[0].post, { text: "I disagree.", author: "Example", quotedText: "Quoted text", quotedAuthor: "Quoted" });
  assert.equal(f.state.reviewHistory[0].id, "x_101");
  assert.equal(f.state.reviewHistory[0].quotedText, "Quoted text");
});

test("reposts use the original tweet; deliberately opened tweets stay visible", async t => {
  const f = fixture(t, '<div data-testid="socialContext">Someone reposted</div>' + tweet("101") + tweet("102"), undefined, "/Example/status/101");
  await until(() => f.state.reviewHistory?.length === 1);
  assert.equal(f.document.querySelector("article").classList.contains("venice-post--hidden"), false);
  assert.equal(f.state.reviewHistory[0].id, "x_102");
  assert.equal(f.calls.length, 1);
});

test("media-only and incomplete tweets fail open instead of borrowing a quote's identity", async t => {
  const f = fixture(t, '<article data-testid="tweet"><div data-testid="User-Name">No own timestamp</div>' + quote + "</article>"
    + '<article data-testid="tweet">' + quote + "</article>"
    + tweet("102", ""));
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(f.calls.length, 0);
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
});

test("X infinite scroll, kept outcomes and live post text changes are recorded", async t => {
  const f = fixture(t, tweet(), async post => ({ probability: post.text === "Keep this" ? 0.1 : 0.9, tokens: 1 }));
  await until(() => f.state.reviewHistory?.length === 1);
  f.document.body.insertAdjacentHTML("beforeend", tweet("102", "Keep this"));
  await until(() => f.state.reviewHistory?.length === 2);
  assert.equal(f.state.reviewHistory[0].outcome, "kept");
  assert.equal((await f.stats()).flaggedToday, 1);
  const first = f.document.querySelector("article");
  first.querySelector('[data-testid="tweetText"]').firstChild.data = "Keep this";
  await until(() => !first.classList.contains("venice-post--hidden"));
  await until(() => f.state.reviewHistory[0].id === "x_101" && f.state.reviewHistory[0].outcome === "kept");
  assert.equal((await f.stats()).flaggedToday, 1);
  assert.equal(f.calls.length, 2, "identical tweet data can reuse the shared cache");
});

test("recycled X nodes restore visibility while stale decisions cannot hide their new post", async t => {
  let resolve;
  const f = fixture(t, tweet(), post => post.text === "A new model!"
    ? new Promise(done => { resolve = done; }) : Promise.resolve({ probability: 0.1, tokens: 1 }));
  await until(() => resolve);
  const article = f.document.querySelector("article");
  const replacement = f.document.createElement("div");
  replacement.innerHTML = tweet("102", "Different tweet");
  article.innerHTML = replacement.querySelector("article").innerHTML;
  resolve({ probability: 1, tokens: 1 });
  await until(() => f.state.reviewHistory?.length === 1);
  assert.equal(f.state.reviewHistory[0].id, "x_102");
  assert.equal(f.state.reviewHistory[0].outcome, "kept");
  assert.equal(article.classList.contains("venice-post--hidden"), false);
});

test("already-hidden X nodes are restored when reused for an incomplete post", async t => {
  const f = fixture(t, tweet());
  await until(() => f.document.querySelector(".venice-post--hidden"));
  const article = f.document.querySelector("article");
  article.innerHTML = quote;
  await until(() => !article.classList.contains("venice-post--hidden"));
  assert.equal(f.calls.length, 1, "a quoted timestamp cannot supply the recycled tweet's identity");
});

test("X threshold changes reuse decisions and global disabling restores removed posts", async t => {
  const f = fixture(t, tweet());
  await until(() => f.state.reviewHistory?.length === 1);
  await f.settings({ xThreshold: 0.95 });
  await until(() => !f.document.querySelector(".venice-post--hidden"));
  await until(() => f.state.reviewHistory[0].outcome === "kept");
  assert.equal(f.calls.length, 1);
  await f.settings({ xThreshold: 0.5 });
  await until(() => f.document.querySelector(".venice-post--hidden"));
  await f.settings({ enabled: false });
  await until(() => !f.document.querySelector(".venice-post--hidden"));
});

test("X API failures leave posts visible without fake kept outcomes or retry loops", async t => {
  const f = fixture(t, tweet(), async () => { throw new Error("Synthetic failure"); });
  await until(() => f.calls.length === 1);
  f.document.body.append(f.document.createElement("div"));
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(f.calls.length, 1);
  assert.equal(f.state.reviewHistory, undefined);
  assert.equal(f.document.querySelector(".venice-post--hidden"), null);
});

test("X SPA navigation to an opened post restores it without another request", async t => {
  const f = fixture(t, tweet());
  await until(() => f.document.querySelector(".venice-post--hidden"));
  f.dom.window.history.pushState(null, "", "/Example/status/101");
  await until(() => !f.document.querySelector(".venice-post--hidden"));
  assert.equal(f.calls.length, 1);
});
