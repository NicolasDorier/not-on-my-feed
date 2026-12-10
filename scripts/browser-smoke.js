import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const extension = fileURLToPath(new URL("../extension/", import.meta.url));
const profile = await mkdtemp(join(process.env.TMPDIR || tmpdir(), "not-on-my-feed-"));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const id = new URL(worker.url()).host;
  // Replace fetch inside the real MV3 worker. No Venice request or credit is used.
  await worker.evaluate(() => {
    globalThis.testCalls = [];
    globalThis.fetch = async (url, options) => {
      if (url === "https://api.venice.ai/api/v1/models?type=decision") {
        return Response.json({ data: [{
          id: "jev-latest", type: "decision",
          model_spec: {
            name: "Jev (System One)", pricing: { input: { usd: 0.042 }, output: { usd: 0 } },
            privacy: "anonymized"
          }
        }] });
      }
      if (url !== "https://api.venice.ai/api/v1/decisions") throw new Error("Unexpected network request");
      const body = JSON.parse(options.body);
      globalThis.testCalls.push(body);
      return Response.json({
        answers: { flagged: { type: "noul", noul: body.state.post.title === "A synthetic kept post" || body.state.post.text === "A kept tweet" ? 0.1 : 0.95 } },
        usage: { input_tokens: 100, output_tokens: 11 }
      });
    };
  });
  // Upgrading from the initial version must not keep offering a saved chat model.
  await worker.evaluate(() => chrome.storage.local.set({ settings: { model: "legacy-chat-model" } }));

  const errors = [];
  // Chromium reuses the fresh profile's initial blank tab for its options page.
  const options = context.pages()[0];
  options.on("pageerror", error => errors.push(error.message));
  await worker.evaluate(() => chrome.runtime.openOptionsPage());
  await options.waitForURL(`chrome-extension://${id}/options.html`);
  await options.getByRole("heading", { name: "Not on my Feed", exact: true }).waitFor();
  assert.equal(await options.getByRole("tab", { name: "Review", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await options.getByLabel("Enable filtering", { exact: true }).isVisible(), false);
  await options.locator(".settings__setup-warning").waitFor();
  await options.getByRole("link", { name: "Add an API key in Settings", exact: true }).click();
  assert.equal(await options.getByRole("tab", { name: "Settings", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await options.getByLabel("Venice API key", { exact: true }).evaluate(element => element === document.activeElement), true);
  assert.equal(await options.getByLabel("Model", { exact: true }).isVisible(), false);
  assert.equal(await options.getByRole("button", { name: "Refresh models" }).isVisible(), false);
  await options.getByLabel("Venice API key", { exact: true }).fill("synthetic-key-not-a-secret");
  assert.equal(await options.getByLabel("Model", { exact: true }).isVisible(), true);
  await options.getByLabel("Venice API key", { exact: true }).fill("   ");
  assert.equal(await options.getByLabel("Model", { exact: true }).isVisible(), false);
  await options.getByLabel("Venice API key", { exact: true }).fill("synthetic-key-not-a-secret");
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  assert.equal(await options.locator(".settings__setup-warning").isVisible(), true, "tab changes do not dismiss the missing-key warning");
  await options.getByRole("tab", { name: "Review", exact: true }).focus();
  await options.keyboard.press("ArrowRight");
  assert.equal(await options.getByRole("tab", { name: "Reddit", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).isVisible(), true);
  assert.equal(await options.getByLabel("Enable filtering", { exact: true }).isVisible(), false);
  await options.keyboard.press("ArrowRight");
  assert.equal(await options.getByRole("tab", { name: "Twitter", exact: true }).getAttribute("aria-selected"), "true");
  await options.keyboard.press("ArrowRight");
  assert.equal(await options.getByRole("tab", { name: "Settings", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await options.getByLabel("Enable filtering", { exact: true }).isVisible(), true);
  await worker.evaluate(() => chrome.runtime.openOptionsPage());
  assert.equal(context.pages().filter(page => new URL(page.url()).pathname.endsWith("/options.html")).length, 1, "reopening focuses the existing configuration tab");
  await options.getByRole("button", { name: "Refresh models" }).click();
  await options.getByText("Models refreshed. Choose one and save.").waitFor();
  assert.equal(await options.getByLabel("Model", { exact: true }).inputValue(), "");
  assert.equal(await options.getByRole("option", { name: /legacy-chat-model/ }).count(), 0);
  const customPolicy = "Flag synthetic test posts. Keep other posts.";
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  await options.getByLabel("Filtering policy", { exact: true }).fill(customPolicy);
  await options.getByRole("button", { name: "Save settings" }).click();
  assert.equal(await options.getByRole("tab", { name: "Settings", exact: true }).getAttribute("aria-selected"), "true", "saving reveals the tab containing a missing required field");
  assert.equal(await options.getByLabel("Model", { exact: true }).evaluate(element => element.validity.valueMissing), true);
  await options.getByLabel("Venice API key", { exact: true }).fill("synthetic-key-not-a-secret");
  assert.equal(await options.locator(".settings__setup-warning").isVisible(), true, "an unsaved key does not enable filtering");
  await options.getByLabel("Model", { exact: true }).selectOption("jev-latest");
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  await options.getByRole("button", { name: "Save settings" }).click();
  await options.getByText("Saved. Open feed tabs update automatically.").waitFor();
  assert.equal(await options.locator(".settings__setup-warning").isVisible(), false, "saving a key clears the warning");
  await options.reload();
  assert.equal(await options.getByRole("tab", { name: "Reddit", exact: true }).getAttribute("aria-selected"), "true", "the Reddit tab survives reload through its URL hash");
  await options.getByText("Key saved. Leave blank to keep it.").waitFor({ state: "attached" });
  assert.equal(await options.getByLabel("Venice API key", { exact: true }).inputValue(), "", "stored key isn't displayed");
  assert.equal(await options.getByLabel("Model", { exact: true }).inputValue(), "jev-latest");
  assert.equal(await options.locator(".settings__actions").isVisible(), false);
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).inputValue(), customPolicy, "the custom policy survives saving and reload");
  await options.getByLabel("Filtering policy", { exact: true }).fill("An unsaved policy change");
  assert.equal(await options.locator(".settings__actions").isVisible(), true);
  await options.getByRole("button", { name: "Discard changes", exact: true }).click();
  await options.getByText("Unsaved changes discarded.", { exact: true }).waitFor();
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).inputValue(), customPolicy, "discard restores the saved policy");
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  const enabledToggle = options.getByLabel("Enable filtering", { exact: true });
  assert.equal(await options.getByLabel("Model", { exact: true }).isVisible(), true, "a saved key keeps the model selector visible with an empty key field");
  await enabledToggle.focus();
  await options.keyboard.press("Space");
  assert.equal(await enabledToggle.isChecked(), false, "toggle supports the keyboard");
  assert.equal(await options.locator(".settings__actions").isVisible(), true);
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings.enabled), true, "toggle changes are not autosaved");
  await options.keyboard.press("Space");
  assert.equal(await enabledToggle.isChecked(), true);
  assert.equal(await options.locator(".settings__actions").isVisible(), false);
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("75");
  assert.equal(await options.locator(".settings__actions").isVisible(), true);
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  assert.equal(await options.locator(".settings__actions").isVisible(), true, "both editable tabs share the save bar");
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  assert.equal(await options.locator(".settings__actions").isVisible(), false, "Review stays free of editing controls");
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "75", "tab switching preserves edits");
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("50");
  assert.equal(await options.locator(".settings__actions").isVisible(), false, "reverting an edit clears dirty state");
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("76");
  await options.getByRole("button", { name: "Discard changes", exact: true }).click();
  await options.getByText("Unsaved changes discarded.", { exact: true }).waitFor();
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "50");

  const twitterPolicy = "Flag synthetic negative tweets. Keep other tweets.";
  await options.getByRole("tab", { name: "Twitter", exact: true }).click();
  await options.getByLabel("Twitter policy", { exact: true }).fill(twitterPolicy);
  await options.getByLabel("Twitter threshold (%)", { exact: true }).fill("65");
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByRole("button", { name: "Save settings" }).click();
  await options.getByText("Saved. Open feed tabs update automatically.").waitFor();
  await options.getByRole("tab", { name: "Twitter", exact: true }).click();
  await options.reload();
  await options.getByLabel("Twitter policy", { exact: true }).waitFor();
  assert.equal(await options.getByRole("tab", { name: "Twitter", exact: true }).getAttribute("aria-selected"), "true");
  await options.waitForFunction(policy => document.querySelector('[name="twitterPolicy"]').value === policy, twitterPolicy);
  assert.equal(await options.getByLabel("Twitter threshold (%)", { exact: true }).inputValue(), "65");
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).inputValue(), customPolicy, "Twitter settings do not overwrite Reddit policy");
  await options.getByLabel("Twitter policy", { exact: true }).fill("Unsaved Twitter policy");
  await options.getByRole("button", { name: "Discard changes", exact: true }).click();
  await options.getByText("Unsaved changes discarded.", { exact: true }).waitFor();
  assert.equal(await options.getByLabel("Twitter policy", { exact: true }).inputValue(), twitterPolicy);

  // Exercise both themes and narrow layouts with the bundled font actually loaded.
  for (const colorScheme of ["light", "dark"]) {
    await options.emulateMedia({ colorScheme });
    for (const tab of ["Settings", "Reddit", "Twitter"]) {
      await options.getByRole("tab", { name: tab, exact: true }).click();
      for (const width of [1280, 390]) {
        await options.setViewportSize({ width, height: 900 });
        await options.evaluate(() => document.fonts.ready);
        assert.equal(await options.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "configuration fits the viewport");
        assert.equal(await options.evaluate(() => document.fonts.check('14px "Open Sans"')), true);
      }
    }
  }
  await options.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await options.locator(".settings__flagged-today").textContent(), "0");
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("77");
  await options.getByLabel("Filtering policy", { exact: true }).fill("Unsaved policy edit");
  await options.getByRole("tab", { name: "Review", exact: true }).click();

  await options.emulateMedia({ reducedMotion: "no-preference" });
  await options.evaluate(() => {
    window.rowAnimations = [];
    document.addEventListener("animationstart", event => {
      if (event.animationName === "review-row-added") {
        window.rowAnimations.push(event.target.querySelector("a").getAttribute("href"));
      }
    });
  });

  await context.route("https://www.reddit.com/**", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><head><title>Synthetic Reddit</title></head><body>
      <article><shreddit-post id="t3_a" subreddit-name="accelerate" post-title="A synthetic negative post" score="10">
      <div slot="text-body">A synthetic preview</div></shreddit-post></article><hr>
      </body></html>`
  }));
  const reddit = await context.newPage();
  reddit.on("pageerror", error => errors.push(error.message));
  await reddit.goto("https://www.reddit.com/r/accelerate/");
  await reddit.locator("article").waitFor({ state: "hidden" });
  await options.waitForFunction(() => document.querySelector(".settings__flagged-today").textContent === "1");
  assert.equal(await options.locator(".settings__scanned-today").textContent(), "1");
  assert.equal(await options.locator(".settings__flag-rate").textContent(), "100%");
  const request = await worker.evaluate(() => globalThis.testCalls[0]);
  assert.deepEqual(Object.keys(request.questions), ["flagged"]);
  assert.equal(request.state.post.voteScore, 10);
  assert.ok(request.questions.flagged.instructions.includes(customPolicy), "inference uses the saved policy, not unsaved edits");
  const review = options.locator(".settings__review-item").filter({ has: options.getByRole("link", { name: "A synthetic negative post", exact: true }) });
  await review.waitFor();
  await options.waitForFunction(() => window.rowAnimations.length === 1);
  assert.deepEqual(await options.evaluate(() => window.rowAnimations), ["https://www.reddit.com/comments/a/"], "a live arrival animates");
  await options.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)));
  assert.equal(await review.locator(".settings__review-body").isVisible(), false, "review rows start collapsed");
  await review.locator(".settings__review-summary").press("Space");
  assert.equal(await review.locator(".settings__review-body").isVisible(), true);
  assert.equal(await review.locator(".settings__review-link").getAttribute("href"), "https://www.reddit.com/comments/a/");
  assert.equal(await review.getByRole("img", { name: "Reddit", exact: true }).count(), 1);
  assert.equal(await review.locator(".settings__review-account").textContent(), "r/accelerate");
  assert.equal(await review.locator(".settings__review-body").textContent(), "A synthetic preview");
  assert.match(await review.locator(".settings__review-scores").textContent(), /Flag probability: 95%/);
  assert.equal(await review.locator(".settings__review-policy p").textContent(), customPolicy, "history keeps the policy used at flag time");
  assert.match(await review.locator(".settings__review-meta").textContent(), /jev-latest/);
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "77", "live statistics preserve unsaved settings");
  assert.equal(await reddit.locator("article").isVisible(), false);
  assert.equal(await reddit.getByRole("button").count(), 0, "removed posts expose no display choices");
  assert.match(await review.locator(".settings__review-meta").textContent(), /Removed/);

  // Removed posts stay removed after reload without a second API request.
  await reddit.reload();
  await reddit.locator("article").waitFor({ state: "hidden" });
  assert.equal(await worker.evaluate(() => globalThis.testCalls.length), 1);
  assert.equal(await options.locator(".settings__flagged-today").textContent(), "1", "cached redisplay does not inflate flags");
  assert.equal(await options.locator(".settings__review-item").count(), 1, "reloads do not duplicate review entries");

  await reddit.evaluate(() => {
    const article = document.createElement("article");
    const post = document.createElement("shreddit-post");
    post.id = "t3_zero";
    post.setAttribute("subreddit-name", "other");
    post.setAttribute("post-title", '<img src=x onerror="alert(1)">');
    post.setAttribute("score", "0");
    article.append(post);
    document.body.append(article);
  });
  await options.waitForFunction(() => document.querySelector(".settings__flagged-today").textContent === "2");
  assert.equal(await worker.evaluate(() => globalThis.testCalls.length), 2, "zero-score posts use the same Venice decision as every other post");
  assert.equal(await worker.evaluate(() => globalThis.testCalls.at(-1).state.post.voteScore), 0);
  assert.equal(await worker.evaluate(() => globalThis.testCalls.at(-1).state.post.subreddit), "other", "scope is part of the policy, not a local allowlist");
  await options.getByRole("link", { name: '<img src=x onerror="alert(1)">', exact: true }).waitFor();
  await options.waitForFunction(() => window.rowAnimations.length === 2);
  assert.deepEqual(await options.evaluate(() => window.rowAnimations), [
    "https://www.reddit.com/comments/a/", "https://www.reddit.com/comments/zero/"
  ], "only the newly inserted row animates, not existing rows");
  await options.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)));
  assert.equal(await options.locator(".settings__history img").count(), 0, "post text is never interpreted as HTML");
  assert.match(await options.locator(".settings__review-item").first().textContent(), /Vote score: 0/);
  assert.match(await options.locator(".settings__review-item").first().textContent(), /jev-latest/);
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "77", "review updates preserve unsaved edits");
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).inputValue(), "Unsaved policy edit", "review updates preserve unsaved policy edits");
  assert.equal(await review.locator(".settings__review-body").isVisible(), true, "live updates preserve expanded rows");
  assert.equal(await options.locator(".settings__review-probability").first().textContent(), "95%");
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  assert.equal(await options.locator(".settings__review-item").count(), 2);
  await options.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await options.evaluate(() => window.rowAnimations.length), 2, "changing tabs does not replay arrival animations");
  assert.equal(await review.locator(".settings__review-outcome").textContent(), "Flagged");
  await reddit.evaluate(() => {
    const article = document.createElement("article");
    article.innerHTML = '<shreddit-post id="t3_kept" subreddit-name="accelerate" post-title="A synthetic kept post" score="10"><div slot="title">A synthetic kept post</div></shreddit-post>';
    document.body.append(article);
  });
  const kept = options.locator(".settings__review-item").filter({ has: options.getByRole("link", { name: "A synthetic kept post", exact: true }) });
  await kept.waitFor();
  assert.equal(await kept.locator(".settings__review-outcome--kept").textContent(), "Kept");
  assert.equal(await review.locator(".settings__review-outcome--flagged").textContent(), "Flagged");
  assert.equal(await kept.locator(".settings__review-probability").textContent(), "10%");
  assert.equal(await reddit.locator("article").last().isVisible(), true);
  assert.equal(await options.locator(".settings__flagged-today").textContent(), "2", "kept decisions do not inflate flag counters");
  assert.equal(await options.locator(".settings__scanned-today").textContent(), "3", "kept decisions count as scanned");
  assert.equal(await options.locator(".settings__flag-rate").textContent(), "66.7%");
  await reddit.reload();
  await options.waitForFunction(() => document.querySelectorAll(".settings__review-item").length === 3);
  assert.equal(await worker.evaluate(() => globalThis.testCalls.length), 3, "reload uses cache and retains kept history");
  await options.setViewportSize({ width: 390, height: 900 });
  assert.equal(await options.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "populated review history fits narrow viewports");
  await options.setViewportSize({ width: 1280, height: 900 });

  if (process.env.SCREENSHOT_DIR) {
    for (const colorScheme of ["light", "dark"]) {
      await options.emulateMedia({ colorScheme });
      await options.screenshot({ path: join(process.env.SCREENSHOT_DIR, `venice-review-${colorScheme}.png`), fullPage: true, animations: "disabled" });
    }
    await options.getByRole("tab", { name: "Settings", exact: true }).click();
    await options.screenshot({ path: join(process.env.SCREENSHOT_DIR, "venice-settings-dark.png"), fullPage: true, animations: "disabled" });
    await options.getByRole("tab", { name: "Reddit", exact: true }).click();
    await options.screenshot({ path: join(process.env.SCREENSHOT_DIR, "venice-reddit-dark.png"), fullPage: true, animations: "disabled" });
    await options.getByRole("tab", { name: "Review", exact: true }).click();
  }

  // Real settings messages must reach existing content scripts without extra permissions.
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByLabel("Enable filtering", { exact: true }).uncheck();
  await options.getByRole("button", { name: "Save settings" }).click();
  await reddit.locator("article").first().waitFor({ state: "visible" });
  assert.equal(await reddit.locator(".venice-filter").count(), 0);
  await options.reload();
  await options.waitForFunction(() => document.querySelector(".settings__flagged-today").textContent === "2");
  assert.equal(await options.getByLabel("Enable filtering", { exact: true }).isChecked(), false, "toggle changes persist after saving");
  assert.equal(await options.locator(".settings__scanned-today").textContent(), "3", "scan counts survive options reload");
  assert.equal(await options.locator(".settings__flag-rate").textContent(), "66.7%");
  assert.equal(await options.locator(".settings__review-item").count(), 3, "both outcomes survive options reload");
  assert.equal(await options.locator(".settings__history").evaluate(element => element.getAnimations({ subtree: true }).length), 0, "saved history does not animate on page load");
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("88");
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  await options.getByText("More actions", { exact: true }).click();
  await options.getByRole("button", { name: "Clear review history", exact: true }).click();
  await options.getByText("No activity yet. Reviewed posts will appear here as you browse Reddit or Twitter.", { exact: true }).waitFor();
  assert.equal(await options.locator(".settings__review-item").count(), 0);
  assert.equal(await options.locator(".settings__scanned-today").textContent(), "3", "clearing history preserves scan counts");
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "88", "clearing review history preserves unsaved edits");

  // Content scripts cannot read the API key through storage or message privileges.
  const sessions = await context.newCDPSession(reddit);
  const worlds = [];
  sessions.on("Runtime.executionContextCreated", event => worlds.push(event.context));
  await sessions.send("Runtime.enable");
  const world = worlds.find(world => world.origin === `chrome-extension://${id}`);
  assert.ok(world, "extension isolated world exists");
  const attempt = await sessions.send("Runtime.evaluate", {
    expression: "chrome.storage.local.get('apiKey').then(() => 'exposed', () => 'blocked')",
    contextId: world.id,
    awaitPromise: true,
    returnByValue: true
  });
  assert.equal(attempt.result.value, "blocked");

  // Exercise Twitter through its actual content-script permissions and worker route.
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByLabel("Enable filtering", { exact: true }).check();
  await options.getByRole("button", { name: "Save settings" }).click();
  await options.getByText("Saved. Open feed tabs update automatically.").waitFor();
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  const twitter = await context.newPage();
  twitter.on("pageerror", error => errors.push(error.message));
  await twitter.route("https://x.com/**", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><body>
      <article data-testid="tweet">
        <div data-testid="User-Name"><a href="/Example">Example</a><a href="/Example/status/2130323117708923363"><time>1h</time></a></div>
        <div data-testid="tweetText">A synthetic negative tweet</div>
        <div role="link"><div data-testid="User-Name"><a href="/Quoted">Quoted</a><a href="/Quoted/status/999"><time>2h</time></a></div><div data-testid="tweetText">Quoted context</div></div>
      </article>
      <article data-testid="tweet">
        <div data-testid="User-Name"><a href="/Other">Other</a><a href="/Other/status/2130323117708923364"><time>1h</time></a></div>
        <div data-testid="tweetText">A kept tweet</div>
      </article>
    </body></html>`
  }));
  await twitter.goto("https://x.com/home");
  await twitter.locator("article").first().waitFor({ state: "hidden" });
  const twitterReview = options.locator(".settings__review-item").filter({ has: options.getByRole("link", { name: "A synthetic negative tweet", exact: true }) });
  const keptTweet = options.locator(".settings__review-item").filter({ has: options.getByRole("link", { name: "A kept tweet", exact: true }) });
  await twitterReview.waitFor();
  await keptTweet.waitFor();
  assert.equal(await twitterReview.locator(".settings__review-link").getAttribute("href"), "https://x.com/i/status/2130323117708923363");
  assert.equal(await twitterReview.getByRole("img", { name: "Twitter", exact: true }).count(), 1);
  assert.equal(await twitterReview.locator(".settings__review-account").textContent(), "@Example");
  assert.equal(await twitterReview.locator(".settings__review-outcome").textContent(), "Flagged");
  assert.equal(await keptTweet.locator(".settings__review-outcome").textContent(), "Kept");
  assert.equal(await twitter.locator("article").last().isVisible(), true);
  await twitterReview.locator(".settings__review-summary").press("Space");
  assert.equal(await twitterReview.locator(".settings__review-policy p").textContent(), twitterPolicy);
  assert.equal(await twitterReview.locator(".settings__review-quote").textContent(), "Quoted @Quoted: Quoted context");
  assert.doesNotMatch(await twitterReview.locator(".settings__review-scores").textContent(), /Vote score/);
  const twitterRequest = await worker.evaluate(() => globalThis.testCalls.find(call => call.state.post.text === "A synthetic negative tweet"));
  assert.deepEqual(twitterRequest.state.post, { text: "A synthetic negative tweet", author: "Example", quotedText: "Quoted context", quotedAuthor: "Quoted" });
  assert.ok(twitterRequest.questions.flagged.instructions.includes(twitterPolicy));
  const callsBeforeReload = await worker.evaluate(() => globalThis.testCalls.length);
  await twitter.reload();
  await twitter.locator("article").first().waitFor({ state: "hidden" });
  assert.equal(await worker.evaluate(() => globalThis.testCalls.length), callsBeforeReload);
  assert.equal(await options.locator(".settings__flagged-today").textContent(), "3", "Twitter and Reddit share daily totals without recounting cached tweets");
  assert.equal(await options.locator(".settings__scanned-today").textContent(), "5");
  assert.equal(await options.locator(".settings__flag-rate").textContent(), "60%");
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByLabel("Enable filtering", { exact: true }).uncheck();
  await options.getByRole("button", { name: "Save settings" }).click();
  await twitter.locator("article").first().waitFor({ state: "visible" });
  await reddit.locator("article").first().waitFor({ state: "visible" });
  await options.getByRole("tab", { name: "Twitter", exact: true }).click();
  if (process.env.SCREENSHOT_DIR) {
    await options.screenshot({ path: join(process.env.SCREENSHOT_DIR, "venice-twitter-dark.png"), fullPage: true, animations: "disabled" });
  }
  await options.getByRole("tab", { name: "Review", exact: true }).click();

  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByRole("button", { name: "Forget key", exact: true }).click();
  await options.locator(".settings__setup-warning").waitFor();
  assert.equal(await options.getByLabel("Model", { exact: true }).isVisible(), false, "forgetting the key hides model selection");
  assert.equal(await options.getByRole("button", { name: "Refresh models" }).isVisible(), false);
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  assert.equal(await options.locator(".settings__setup-warning").isVisible(), true, "removing the key restores the warning");

  await options.emulateMedia({ reducedMotion: "reduce" });
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ recentFlags: [{
      id: "t3_reduced", date: "2026-12-09", flaggedAt: Date.now(),
      title: "Reduced motion arrival", voteScore: 0, mode: "remove", probability: 0.9,
      model: "jev-latest", threshold: 0.5, policy: "Test policy"
    }] });
  });
  await options.getByRole("link", { name: "Reduced motion arrival", exact: true }).waitFor();
  assert.equal(await options.locator(".settings__history").evaluate(element => element.getAnimations({ subtree: true }).length), 0, "reduced motion disables arrival animations");

  await worker.evaluate(async () => {
    await chrome.storage.local.set({ recentFlags: [{
      id: "t3_legacy", date: "2026-12-09", flaggedAt: Date.now(), kind: "antis",
      title: "An older review entry", probability: 0.9, threshold: 0.7,
      scores: { doom: 0.2, antis: 0.9 }, model: "jev-latest", mode: "tag"
    }] });
  });
  const legacyReview = options.locator(".settings__review-item");
  await options.getByRole("link", { name: "An older review entry", exact: true }).waitFor();
  await legacyReview.locator(".settings__review-summary").press("Space");
  assert.match(await legacyReview.locator(".settings__review-meta").textContent(), /Previous policy/);
  assert.equal(await legacyReview.locator(".settings__review-probability").textContent(), "90%");
  assert.deepEqual(errors, []);
  console.log("Browser smoke passed: configuration tab, saved settings, responsive themes, bundled fonts, model discovery, Reddit and Twitter filtering, cache, live settings, key isolation.");
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
