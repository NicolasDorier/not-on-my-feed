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
      if (globalThis.pauseDecision) await globalThis.pauseDecision;
      return Response.json({
        answers: { flagged: { type: "noul", noul: body.state.post.title === "A synthetic kept post" || body.state.post.text === "A kept tweet" ? 0.1 : 0.95 } },
        usage: { input_tokens: 100, output_tokens: 11 }
      });
    };
  });
  // Refreshing must drop a saved model that is no longer offered.
  await worker.evaluate(() => chrome.storage.local.set({ settings: { model: "unavailable-model" } }));

  const errors = [];
  // Chromium reuses the fresh profile's initial blank tab for its options page.
  const options = context.pages()[0];
  // Set up existing scenarios; the slider's actual keyboard interaction is exercised below.
  const setThreshold = (name, value) => options.locator(`[name="${name}"]`).evaluate((input, value) => {
    input.value = String(value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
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
  assert.equal(await options.getByLabel("Decision model", { exact: true }).isVisible(), false);
  assert.equal(await options.getByRole("button", { name: "Refresh models" }).isVisible(), false);
  await options.getByLabel("Venice API key", { exact: true }).fill("synthetic-key-not-a-secret");
  assert.equal(await options.getByLabel("Decision model", { exact: true }).isVisible(), true);
  await options.getByLabel("Venice API key", { exact: true }).fill("   ");
  assert.equal(await options.getByLabel("Decision model", { exact: true }).isVisible(), false);
  await options.getByLabel("Venice API key", { exact: true }).fill("synthetic-key-not-a-secret");
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  assert.equal(await options.locator(".settings__setup-warning").isVisible(), true, "tab changes do not dismiss the missing-key warning");
  await options.getByRole("tab", { name: "Review", exact: true }).focus();
  await options.keyboard.press("ArrowRight");
  assert.equal(await options.getByRole("tab", { name: "Reddit", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).isVisible(), true);
  assert.equal(await options.getByLabel("Enable filtering", { exact: true }).isVisible(), false);
  await options.keyboard.press("ArrowRight");
  assert.equal(await options.getByRole("tab", { name: "X", exact: true }).getAttribute("aria-selected"), "true");
  await options.keyboard.press("ArrowRight");
  assert.equal(await options.getByRole("tab", { name: "Settings", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await options.getByLabel("Enable filtering", { exact: true }).isVisible(), true);
  await worker.evaluate(() => chrome.runtime.openOptionsPage());
  assert.equal(context.pages().filter(page => new URL(page.url()).pathname.endsWith("/options.html")).length, 1, "reopening focuses the existing configuration tab");
  await options.getByRole("button", { name: "Refresh models" }).click();
  await options.getByText("Models refreshed. Choose one and save.").waitFor();
  assert.equal(await options.getByLabel("Decision model", { exact: true }).inputValue(), "");
  assert.equal(await options.getByRole("option", { name: /unavailable-model/ }).count(), 0);
  const customPolicy = "Flag synthetic test posts. Keep other posts.";
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  await options.getByLabel("Filtering policy", { exact: true }).fill(customPolicy);
  await options.getByRole("button", { name: "Save settings" }).click();
  assert.equal(await options.getByRole("tab", { name: "Settings", exact: true }).getAttribute("aria-selected"), "true", "saving reveals the tab containing a missing required field");
  assert.equal(await options.getByLabel("Decision model", { exact: true }).evaluate(element => element.validity.valueMissing), true);
  await options.getByLabel("Venice API key", { exact: true }).fill("synthetic-key-not-a-secret");
  assert.equal(await options.locator(".settings__setup-warning").isVisible(), true, "an unsaved key does not enable filtering");
  await options.getByLabel("Decision model", { exact: true }).selectOption("jev-latest");
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  await options.getByRole("button", { name: "Save settings" }).click();
  await options.getByText("Saved. Open feed tabs update automatically.").waitFor();
  assert.equal(await options.locator(".settings__setup-warning").isVisible(), false, "saving a key clears the warning");
  await options.reload();
  assert.equal(await options.getByRole("tab", { name: "Reddit", exact: true }).getAttribute("aria-selected"), "true", "the Reddit tab survives reload through its URL hash");
  await options.getByText("Key saved. Leave blank to keep it.").waitFor({ state: "attached" });
  assert.equal(await options.getByLabel("Venice API key", { exact: true }).inputValue(), "", "stored key isn't displayed");
  assert.equal(await options.getByLabel("Decision model", { exact: true }).inputValue(), "jev-latest");
  assert.equal(await options.locator(".settings__actions").isVisible(), false);
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).inputValue(), customPolicy, "the custom policy survives saving and reload");
  await options.getByLabel("Filtering policy", { exact: true }).fill("An unsaved policy change");
  assert.equal(await options.locator(".settings__actions").isVisible(), true);
  await options.getByRole("button", { name: "Discard changes", exact: true }).click();
  await options.getByText("Unsaved changes discarded.", { exact: true }).waitFor();
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).inputValue(), customPolicy, "discard restores the saved policy");
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  const enabledToggle = options.getByLabel("Enable filtering", { exact: true });
  assert.equal(await options.getByLabel("Decision model", { exact: true }).isVisible(), true, "a saved key keeps the model selector visible with an empty key field");
  await enabledToggle.focus();
  await options.keyboard.press("Space");
  assert.equal(await enabledToggle.isChecked(), false, "toggle supports the keyboard");
  assert.equal(await options.locator(".settings__actions").isVisible(), true);
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings.enabled), true, "toggle changes are not autosaved");
  await options.keyboard.press("Space");
  assert.equal(await enabledToggle.isChecked(), true);
  assert.equal(await options.locator(".settings__actions").isVisible(), false);
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  await setThreshold("threshold", 75);
  assert.equal(await options.locator(".settings__actions").isVisible(), true);
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  assert.equal(await options.locator(".settings__actions").isVisible(), true, "both editable tabs share the save bar");
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  assert.equal(await options.locator(".settings__actions").isVisible(), false, "Review stays free of editing controls");
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "75", "tab switching preserves edits");
  await setThreshold("threshold", 50);
  assert.equal(await options.locator(".settings__actions").isVisible(), false, "reverting an edit clears dirty state");
  await setThreshold("threshold", 76);
  await options.getByRole("button", { name: "Discard changes", exact: true }).click();
  await options.getByText("Unsaved changes discarded.", { exact: true }).waitFor();
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "50");
  assert.equal(await options.locator('output[for="threshold"]').textContent(), "50%", "discard also restores the slider readout");

  const xPolicy = "Flag synthetic negative posts. Keep other posts.";
  await options.getByRole("tab", { name: "X", exact: true }).click();
  await options.getByLabel("X policy", { exact: true }).fill(xPolicy);
  await setThreshold("xThreshold", 65);
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByRole("button", { name: "Save settings" }).click();
  await options.getByText("Saved. Open feed tabs update automatically.").waitFor();
  await options.getByRole("tab", { name: "X", exact: true }).click();
  await options.reload();
  await options.getByLabel("X policy", { exact: true }).waitFor();
  assert.equal(await options.getByRole("tab", { name: "X", exact: true }).getAttribute("aria-selected"), "true");
  await options.waitForFunction(policy => document.querySelector('[name="xPolicy"]').value === policy, xPolicy);
  assert.equal(await options.getByLabel("X threshold (%)", { exact: true }).inputValue(), "65");
  assert.equal(await options.locator('output[for="x-threshold"]').textContent(), "65%", "the readout follows the saved threshold on reload");
  assert.equal(await options.getByLabel("Filtering policy", { exact: true }).inputValue(), customPolicy, "X settings do not overwrite Reddit policy");
  await options.getByLabel("X policy", { exact: true }).fill("Unsaved X policy");
  await options.getByRole("button", { name: "Discard changes", exact: true }).click();
  await options.getByText("Unsaved changes discarded.", { exact: true }).waitFor();
  assert.equal(await options.getByLabel("X policy", { exact: true }).inputValue(), xPolicy);

  // Exercise both themes and narrow layouts with the bundled font actually loaded.
  for (const colorScheme of ["light", "dark"]) {
    await options.emulateMedia({ colorScheme });
    for (const tab of ["Settings", "Reddit", "X"]) {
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
  await setThreshold("threshold", 77);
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
  await kept.locator(".settings__review-summary").press("Space");
  await kept.getByRole("button", { name: "Try current policy", exact: true }).click();
  const reviewDialog = options.getByRole("dialog", { name: "Test Reddit policy", exact: true });
  assert.equal(JSON.parse(await reviewDialog.getByLabel("State (JSON)", { exact: true }).inputValue()).post.title, "A synthetic kept post", "Review opens the dialog with the selected captured post data");
  await reviewDialog.getByRole("button", { name: "Close", exact: true }).click();
  await options.getByRole("tab", { name: "Review", exact: true }).click();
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
  await setThreshold("threshold", 88);
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  await options.getByText("More actions", { exact: true }).click();
  await options.getByRole("button", { name: "Clear review history", exact: true }).click();
  await options.getByText("No activity yet. Reviewed posts will appear here as you browse Reddit or X.", { exact: true }).waitFor();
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

  // Exercise X through its actual content-script permissions and worker route.
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByLabel("Enable filtering", { exact: true }).check();
  await options.getByRole("button", { name: "Save settings" }).click();
  await options.getByText("Saved. Open feed tabs update automatically.").waitFor();
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  const x = await context.newPage();
  x.on("pageerror", error => errors.push(error.message));
  await x.route("https://x.com/**", route => route.fulfill({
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
  await x.goto("https://x.com/home");
  await x.locator("article").first().waitFor({ state: "hidden" });
  const xReview = options.locator(".settings__review-item").filter({ has: options.getByRole("link", { name: "A synthetic negative tweet", exact: true }) });
  const keptTweet = options.locator(".settings__review-item").filter({ has: options.getByRole("link", { name: "A kept tweet", exact: true }) });
  await xReview.waitFor();
  await keptTweet.waitFor();
  assert.equal(await xReview.locator(".settings__review-link").getAttribute("href"), "https://x.com/i/status/2130323117708923363");
  assert.equal(await xReview.getByRole("img", { name: "X", exact: true }).count(), 1);
  assert.equal(await xReview.locator(".settings__review-account").textContent(), "@Example");
  assert.equal(await xReview.locator(".settings__review-outcome").textContent(), "Flagged");
  assert.equal(await keptTweet.locator(".settings__review-outcome").textContent(), "Kept");
  assert.equal(await x.locator("article").last().isVisible(), true);
  await xReview.locator(".settings__review-summary").press("Space");
  assert.equal(await xReview.locator(".settings__review-policy p").textContent(), xPolicy);
  assert.equal(await xReview.locator(".settings__review-quote").textContent(), "Quoted @Quoted: Quoted context");
  assert.doesNotMatch(await xReview.locator(".settings__review-scores").textContent(), /Vote score/);
  const xRequest = await worker.evaluate(() => globalThis.testCalls.find(call => call.state.post.text === "A synthetic negative tweet"));
  assert.deepEqual(xRequest.state.post, { text: "A synthetic negative tweet", author: "Example", quotedText: "Quoted context", quotedAuthor: "Quoted" });
  assert.ok(xRequest.questions.flagged.instructions.includes(xPolicy));
  const callsBeforeReload = await worker.evaluate(() => globalThis.testCalls.length);
  await x.reload();
  await x.locator("article").first().waitFor({ state: "hidden" });
  assert.equal(await worker.evaluate(() => globalThis.testCalls.length), callsBeforeReload);
  assert.equal(await options.locator(".settings__flagged-today").textContent(), "3", "X and Reddit share daily totals without recounting cached posts");
  assert.equal(await options.locator(".settings__scanned-today").textContent(), "5");
  assert.equal(await options.locator(".settings__flag-rate").textContent(), "60%");
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByLabel("Enable filtering", { exact: true }).uncheck();
  await options.getByRole("button", { name: "Save settings" }).click();
  await x.locator("article").first().waitFor({ state: "visible" });
  await reddit.locator("article").first().waitFor({ state: "visible" });
  await options.getByRole("tab", { name: "X", exact: true }).click();
  if (process.env.SCREENSHOT_DIR) {
    await options.screenshot({ path: join(process.env.SCREENSHOT_DIR, "x-dark.png"), fullPage: true, animations: "disabled" });
  }
  await options.getByRole("tab", { name: "Review", exact: true }).click();

  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByRole("button", { name: "Forget key", exact: true }).click();
  await options.locator(".settings__setup-warning").waitFor();
  assert.equal(await options.getByLabel("Decision model", { exact: true }).isVisible(), false, "forgetting the key hides model selection");
  assert.equal(await options.getByRole("button", { name: "Refresh models" }).isVisible(), false);
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  assert.equal(await options.locator(".settings__setup-warning").isVisible(), true, "removing the key restores the warning");

  await options.emulateMedia({ reducedMotion: "reduce" });
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ reviewHistory: [{
      id: "t3_reduced", source: "reddit", date: "2026-12-09", reviewedAt: Date.now(),
      title: "Reduced motion arrival", voteScore: 0, outcome: "flagged", probability: 0.9,
      model: "jev-latest", threshold: 0.5, policy: "Test policy"
    }] });
  });
  await options.getByRole("link", { name: "Reduced motion arrival", exact: true }).waitFor();
  assert.equal(await options.locator(".settings__history").evaluate(element => element.getAnimations({ subtree: true }).length), 0, "reduced motion disables arrival animations");

  // Exercise the dialog through the real worker with drafts only; no feed settings are saved.
  const feedState = () => worker.evaluate(() => chrome.storage.local.get(["settings", "apiKey", "decisionCache", "reviewHistory", "reviewStats"]));
  const beforePreview = await feedState();
  const callsBeforePreview = await worker.evaluate(() => globalThis.testCalls.length);
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  await options.getByLabel("Venice API key", { exact: true }).fill("draft-test-key");
  await options.getByRole("tab", { name: "Reddit", exact: true }).click();
  const draftPolicy = "Flag posts advertising a subscription.";
  await options.getByLabel("Filtering policy", { exact: true }).fill(draftPolicy);
  const slider = options.getByRole("slider", { name: "Filtering threshold (%)", exact: true });
  await slider.press("End");
  for (let i = 0; i < 5; i++) await slider.press("ArrowLeft");
  assert.equal(await options.locator('output[for="threshold"]').textContent(), "95%", "keyboard changes update the readout");
  const opener = options.getByRole("button", { name: "Test this policy", exact: true });
  await opener.click();
  const dialog = options.getByRole("dialog", { name: "Test Reddit policy", exact: true });
  const stateInput = dialog.getByLabel("State (JSON)", { exact: true });
  await stateInput.fill("{");
  await dialog.getByRole("button", { name: "Test policy", exact: true }).click();
  await dialog.getByText(/Invalid JSON/).waitFor();
  assert.equal(await worker.evaluate(() => globalThis.testCalls.length), callsBeforePreview, "invalid JSON must not spend credits");
  const draftState = JSON.stringify({ post: { title: "A dialog preview", body: "Try our subscription." } }, null, 2);
  await stateInput.fill(draftState);
  await dialog.getByRole("button", { name: "Test policy", exact: true }).click();
  await dialog.locator(".settings__review-outcome").getByText("Kept", { exact: true }).waitFor();
  const previewRequest = await worker.evaluate(() => globalThis.testCalls.at(-1));
  assert.equal(previewRequest.state.post.title, "A dialog preview");
  assert.ok(previewRequest.questions.flagged.instructions.includes(draftPolicy), "testing uses the unsaved policy");
  assert.equal(await dialog.locator(".settings__test-probability").textContent(), "95%");
  await options.keyboard.press("Escape");
  assert.equal(await opener.evaluate(element => element === document.activeElement), true, "Escape returns focus to the opener");
  await opener.click();
  assert.equal(await stateInput.inputValue(), draftState, "closing the dialog preserves edited state");
  assert.equal(await dialog.locator(".settings__review-outcome").textContent(), "Kept", "equality with the threshold is kept, including after reopening");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await slider.press("ArrowLeft");
  await opener.click();
  assert.equal(await dialog.locator(".settings__review-outcome").textContent(), "Flagged", "a changed threshold recomputes the outcome on reopening");
  assert.equal(await worker.evaluate(() => globalThis.testCalls.length), callsBeforePreview + 1, "reopening and threshold changes do not make paid requests");

  // Closing and editing while a request is pending must not surface an obsolete result.
  await worker.evaluate(() => {
    globalThis.pauseDecision = new Promise(resolve => { globalThis.resumeDecision = resolve; });
  });
  await dialog.getByRole("button", { name: "Test policy", exact: true }).click();
  await dialog.getByRole("button", { name: "Testing…", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await options.getByLabel("Filtering policy", { exact: true }).fill("Keep subscription announcements.");
  await opener.click();
  await worker.evaluate(() => globalThis.resumeDecision());
  await dialog.getByText(/changed.*again/).waitFor();
  assert.equal(await dialog.locator(".settings__test-result").isVisible(), false, "a response for an earlier draft must not appear as the current result");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();

  await options.getByRole("tab", { name: "X", exact: true }).click();
  const draftXPolicy = "Keep questions about new projects.";
  await options.getByLabel("X policy", { exact: true }).fill(draftXPolicy);
  await options.getByRole("slider", { name: "X threshold (%)", exact: true }).press("End");
  await options.getByRole("button", { name: "Test this policy", exact: true }).click();
  const xDialog = options.getByRole("dialog", { name: "Test X policy", exact: true });
  await xDialog.getByLabel("State (JSON)", { exact: true }).fill(JSON.stringify({ post: { text: "A preview for X", author: "Example" } }));
  await xDialog.getByRole("button", { name: "Test policy", exact: true }).click();
  await xDialog.locator(".settings__test-result").waitFor();
  const xPreviewRequest = await worker.evaluate(() => globalThis.testCalls.at(-1));
  assert.equal(xPreviewRequest.state.post.text, "A preview for X");
  assert.equal(await xDialog.locator(".settings__test-probability").textContent(), "95%");
  assert.equal(await xDialog.locator(".settings__review-outcome").textContent(), "Kept", "X uses its own 100% threshold, not Reddit's 94%");
  assert.ok(xPreviewRequest.questions.flagged.instructions.includes(draftXPolicy), "the X dialog uses the X draft, not the Reddit policy");
  assert.deepEqual(await feedState(), beforePreview, "dialog tests and unsaved slider changes leave settings, key, cache, Review and counters untouched");
  assert.deepEqual(errors, []);
  console.log("Browser smoke passed: settings and sliders, policy dialogs, responsive themes, Reddit and X filtering, cache, live settings, key isolation.");
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
