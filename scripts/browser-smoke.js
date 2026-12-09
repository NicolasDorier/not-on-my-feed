import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const extension = fileURLToPath(new URL("../extension/", import.meta.url));
const profile = await mkdtemp(join(process.env.TMPDIR || tmpdir(), "venice-bubble-"));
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
        answers: { doom: { type: "noul", noul: 0.95 }, antis: { type: "noul", noul: 0.05 } },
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
  await options.getByRole("heading", { name: "Venice Bubble", exact: true }).waitFor();
  assert.equal(await options.getByRole("tab", { name: "Review", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await options.getByLabel("Enable filtering", { exact: true }).isVisible(), false);
  await options.getByRole("tab", { name: "Review", exact: true }).focus();
  await options.keyboard.press("ArrowRight");
  assert.equal(await options.getByRole("tab", { name: "Settings", exact: true }).getAttribute("aria-selected"), "true");
  assert.equal(await options.getByLabel("Enable filtering", { exact: true }).isVisible(), true);
  await worker.evaluate(() => chrome.runtime.openOptionsPage());
  assert.equal(context.pages().filter(page => new URL(page.url()).pathname.endsWith("/options.html")).length, 1, "reopening focuses the existing configuration tab");
  await options.getByRole("button", { name: "Refresh models" }).click();
  await options.getByText("Models refreshed. Choose one and save.").waitFor();
  assert.equal(await options.getByLabel("Model", { exact: true }).inputValue(), "");
  assert.equal(await options.getByRole("option", { name: /legacy-chat-model/ }).count(), 0);
  await options.getByLabel("Venice API key", { exact: true }).fill("synthetic-key-not-a-secret");
  await options.getByLabel("Model", { exact: true }).selectOption("jev-latest");
  await options.getByLabel("Flagged posts", { exact: true }).selectOption("stub");
  await options.getByRole("button", { name: "Save settings" }).click();
  await options.getByText("Saved. Open Reddit tabs update automatically.").waitFor();
  await options.reload();
  await options.getByText("Key saved. Leave blank to keep it.").waitFor();
  assert.equal(await options.getByLabel("Venice API key", { exact: true }).inputValue(), "", "stored key isn't displayed");
  assert.equal(await options.getByLabel("Model", { exact: true }).inputValue(), "jev-latest");
  assert.equal(await options.getByLabel("Flagged posts", { exact: true }).inputValue(), "stub");
  assert.equal(await options.locator(".settings__actions").isVisible(), false);
  const negativeToggle = options.getByLabel("Negative about AI or progress", { exact: true });
  await negativeToggle.focus();
  await options.keyboard.press("Space");
  assert.equal(await negativeToggle.isChecked(), false, "toggle supports the keyboard");
  assert.equal(await options.locator(".settings__actions").isVisible(), true);
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings.hideDoom), true, "toggle changes are not autosaved");
  await options.keyboard.press("Space");
  assert.equal(await negativeToggle.isChecked(), true);
  assert.equal(await options.locator(".settings__actions").isVisible(), false);
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("75");
  assert.equal(await options.locator(".settings__actions").isVisible(), true);
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  await options.getByRole("tab", { name: "Settings", exact: true }).click();
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "75", "tab switching preserves edits");
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("70");
  assert.equal(await options.locator(".settings__actions").isVisible(), false, "reverting an edit clears dirty state");
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("76");
  await options.getByRole("button", { name: "Discard changes", exact: true }).click();
  await options.getByText("Unsaved changes discarded.", { exact: true }).waitFor();
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "70");

  // Exercise both themes and narrow layouts with the bundled font actually loaded.
  for (const colorScheme of ["light", "dark"]) {
    await options.emulateMedia({ colorScheme });
    for (const width of [1280, 390]) {
      await options.setViewportSize({ width, height: 900 });
      await options.evaluate(() => document.fonts.ready);
      assert.equal(await options.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "configuration fits the viewport");
      assert.equal(await options.evaluate(() => document.fonts.check('14px "Open Sans"')), true);
    }
  }
  await options.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await options.locator(".settings__flagged-today").textContent(), "0");
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("77");
  await options.getByRole("tab", { name: "Review", exact: true }).click();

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
  await reddit.getByRole("button", { name: "Show", exact: true }).waitFor();
  await options.waitForFunction(() => document.querySelector(".settings__flagged-today").textContent === "1");
  assert.equal(await options.locator(".settings__flagged-total").textContent(), "1");
  assert.equal(await options.locator('.settings__count[data-period="today"][data-kind="doom"]').textContent(), "1");
  const review = options.locator(".settings__review-item").filter({ has: options.getByRole("link", { name: "A synthetic negative post", exact: true }) });
  await review.waitFor();
  assert.equal(await review.locator(".settings__review-body").isVisible(), false, "review rows start collapsed");
  await review.locator(".settings__review-reason").click();
  assert.equal(await review.locator(".settings__review-body").isVisible(), true);
  assert.equal(await review.locator(".settings__review-link").getAttribute("href"), "https://www.reddit.com/comments/a/");
  assert.equal(await review.locator(".settings__review-body").textContent(), "A synthetic preview");
  assert.match(await review.locator(".settings__review-scores").textContent(), /Negative: 95%/);
  assert.match(await review.locator(".settings__review-meta").textContent(), /jev-latest/);
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "77", "live statistics preserve unsaved settings");
  assert.equal(await reddit.locator("article").isVisible(), false);
  await reddit.getByRole("button", { name: "Show", exact: true }).click();
  assert.equal(await reddit.locator("article").isVisible(), true);

  // Reload clears the user's reveal; cached scores must avoid a second API request.
  await reddit.reload();
  await reddit.getByRole("button", { name: "Show", exact: true }).waitFor();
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
  assert.equal(await options.locator('.settings__count[data-period="today"][data-kind="score"]').textContent(), "1");
  assert.equal(await worker.evaluate(() => globalThis.testCalls.length), 1, "score flags don't call Venice");
  await options.getByRole("link", { name: '<img src=x onerror="alert(1)">', exact: true }).waitFor();
  assert.equal(await options.locator(".settings__history img").count(), 0, "post text is never interpreted as HTML");
  assert.match(await options.locator(".settings__review-item").first().textContent(), /No AI classification/);
  assert.equal(await options.getByLabel("Filtering threshold (%)", { exact: true }).inputValue(), "77", "review updates preserve unsaved edits");
  assert.equal(await review.locator(".settings__review-body").isVisible(), true, "live updates preserve expanded rows");
  await options.getByRole("button", { name: "Zero score", exact: true }).click();
  assert.equal(await options.locator(".settings__review-item").count(), 1);
  assert.equal(await options.locator(".settings__review-probability").textContent(), "Score 0");
  await options.getByRole("button", { name: "Smug", exact: true }).click();
  await options.getByText("No flagged posts match this filter.", { exact: true }).waitFor();
  await options.getByRole("button", { name: "All", exact: true }).click();
  assert.equal(await options.locator(".settings__review-item").count(), 2);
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
  assert.equal(await options.locator(".settings__flagged-total").textContent(), "2", "flag counts survive options reload");
  assert.equal(await options.locator(".settings__review-item").count(), 2, "review entries survive options reload");
  await options.getByLabel("Filtering threshold (%)", { exact: true }).fill("88");
  await options.getByRole("tab", { name: "Review", exact: true }).click();
  await options.getByText("More actions", { exact: true }).click();
  await options.getByRole("button", { name: "Clear review history", exact: true }).click();
  await options.getByText("No review history yet. Flagged posts will appear here as you browse Reddit.", { exact: true }).waitFor();
  assert.equal(await options.locator(".settings__review-item").count(), 0);
  assert.equal(await options.locator(".settings__flagged-total").textContent(), "2");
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
  assert.deepEqual(errors, []);
  console.log("Browser smoke passed: configuration tab, saved settings, responsive themes, bundled fonts, model discovery, Reddit filtering, cache, live settings, key isolation.");
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
