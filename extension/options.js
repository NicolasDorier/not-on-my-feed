import { normalizePost } from "./core.js";

const form = document.querySelector(".settings__form");
const field = name => form.elements.namedItem(name);
const status = document.querySelector(".settings__status");
let selectedModel = "";
let modelOptions = [];
let historySignature = "";
let recentHistory = [];
let historyLoaded = false;
const expandedHistory = new Set();
let savedForm = "";
let hasSavedApiKey = false;
const policyTests = new Map();

const formSnapshot = () => JSON.stringify([...new FormData(form)]);
function updateDirty() {
  document.querySelector(".settings__actions").hidden = !document.getElementById("review-panel").hidden || formSnapshot() === savedForm;
}

const tabs = [...document.querySelectorAll(".settings__tab")];
function selectTab(tab) {
  if (!status.classList.contains("settings__status--error")) status.textContent = "";
  for (const button of tabs) {
    const selected = button === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.getElementById(button.getAttribute("aria-controls")).hidden = !selected;
  }
  history.replaceState(null, "", `#${tab.id.replace(/-tab$/, "")}`);
  updateDirty();
}
tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", event => {
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectTab(tabs[next]);
    tabs[next].focus();
  });
});
selectTab(tabs.find(tab => `#${tab.id.replace(/-tab$/, "")}` === location.hash) || tabs[0]);
document.querySelector(".settings__configure-key").addEventListener("click", event => {
  event.preventDefault();
  selectTab(document.getElementById("settings-tab"));
  field("apiKey").focus();
});
form.addEventListener("input", updateDirty);
form.addEventListener("change", updateDirty);
field("apiKey").addEventListener("input", updateModelVisibility);

function updateThresholds() {
  for (const slider of form.querySelectorAll(".settings__slider input")) {
    const value = `${slider.value}%`;
    slider.nextElementSibling.value = value;
    slider.setAttribute("aria-valuetext", value);
  }
}
for (const slider of form.querySelectorAll(".settings__slider input")) {
  slider.addEventListener("input", updateThresholds);
}

function updateModelVisibility() {
  const available = hasSavedApiKey || Boolean(field("apiKey").value.trim());
  document.querySelector(".settings__models").hidden = !available;
  field("model").required = available;
  for (const test of policyTests.values()) test.update();
}

async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok || result.error) throw new Error(result?.error || "Extension is unavailable.");
  return result;
}

function showModels() {
  const select = field("model");
  select.replaceChildren();
  if (selectedModel && !modelOptions.some(model => model.id === selectedModel)) {
    select.add(new Option(`${selectedModel} (saved; refresh to check availability)`, selectedModel));
  }
  if (!selectedModel) select.add(new Option("Choose a model", ""));
  for (const model of modelOptions) {
    const price = value => typeof value === "number" ? `$${value}` : "?";
    select.add(new Option(`${model.name} · ${price(model.input)}/${price(model.output)} · ${model.privacy}`, model.id));
  }
  select.value = selectedModel;
}

function showStats(stats) {
  document.querySelector(".settings__flagged-today").textContent = stats.flaggedToday.toLocaleString();
  document.querySelector(".settings__scanned-today").textContent = stats.scannedToday.toLocaleString();
  const rate = stats.scannedToday ? stats.flaggedToday / stats.scannedToday * 100 : 0;
  document.querySelector(".settings__flag-rate").textContent = `${rate.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}

function showHistory(entries) {
  const previousKeys = new Set(recentHistory.map(entry => `${entry.date}:${entry.id}`));
  const animateNew = historyLoaded;
  recentHistory = entries;
  historyLoaded = true;
  const signature = JSON.stringify(entries);
  if (signature === historySignature) return;
  historySignature = signature;
  const history = document.querySelector(".settings__history");
  const fragment = document.createDocumentFragment();
  const percent = value => typeof value === "number" ? `${Math.round(value * 100)}%` : "not available";
  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "settings__history-empty";
    empty.textContent = "No activity yet. Reviewed posts will appear here as you browse Reddit or X.";
    fragment.append(empty);
  }
  for (const entry of entries) {
    const isX = entry.source === "x";
    const item = document.createElement("details");
    item.className = "settings__review-item";
    const key = `${entry.date}:${entry.id}`;
    if (animateNew && !previousKeys.has(key)) {
      item.classList.add("settings__review-item--new");
      item.addEventListener("animationend", () => item.classList.remove("settings__review-item--new"), { once: true });
    }
    item.open = expandedHistory.has(key);
    item.addEventListener("toggle", () => {
      if (item.isConnected) {
        if (item.open) expandedHistory.add(key);
        else expandedHistory.delete(key);
      }
    });
    const summary = document.createElement("summary");
    summary.className = "settings__review-summary";
    const heading = document.createElement("span");
    heading.className = "settings__review-title";
    const icon = document.querySelector(`#${isX ? "x" : "reddit"}-tab svg`).cloneNode(true);
    icon.setAttribute("class", "settings__review-source");
    icon.removeAttribute("aria-hidden");
    icon.setAttribute("role", "img");
    icon.setAttribute("aria-label", isX ? "X" : "Reddit");
    heading.append(icon);
    const link = document.createElement("a");
    link.className = "settings__review-link";
    // Construct links locally from worker-validated IDs, never from page URLs.
    link.href = isX
      ? `https://x.com/i/status/${encodeURIComponent(entry.id.replace(/^x_/, ""))}`
      : `https://www.reddit.com/comments/${encodeURIComponent(entry.id.replace(/^t3_/, ""))}/`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = entry.title;
    heading.append(link);
    const account = isX ? (entry.author ? `@${entry.author}` : "") : (entry.subreddit ? `r/${entry.subreddit}` : "");
    if (account) {
      const context = document.createElement("span");
      context.className = "settings__review-account";
      context.textContent = account;
      context.title = account;
      heading.append(context);
    }
    const probability = document.createElement("span");
    probability.className = "settings__review-probability";
    probability.textContent = percent(entry.probability);
    const outcome = document.createElement("span");
    const isFlagged = entry.outcome === "flagged";
    outcome.className = `settings__review-outcome settings__review-outcome--${isFlagged ? "flagged" : "kept"}`;
    outcome.textContent = isFlagged ? "Flagged" : "Kept";
    summary.append(heading, outcome, probability);
    const meta = document.createElement("p");
    meta.className = "settings__review-meta";
    meta.textContent = [
      isX ? `X${entry.author ? ` · @${entry.author}` : ""}` : entry.subreddit ? `r/${entry.subreddit}` : "Reddit",
      new Date(entry.reviewedAt).toLocaleString(),
      isFlagged ? "Removed" : "Kept visible",
      `${entry.model} · threshold ${percent(entry.threshold)}`
    ].filter(Boolean).join(" · ");
    const scores = document.createElement("p");
    scores.className = "settings__review-scores";
    scores.textContent = `Flag probability: ${percent(entry.probability)}${isX ? "" : ` · Vote score: ${entry.voteScore ?? "unknown"}`}`;
    const body = document.createElement("p");
    body.className = "settings__review-body";
    body.textContent = (isX ? entry.text : entry.body) || "No body preview was visible in the feed.";
    item.append(summary, meta, scores, body);
    if (isX && entry.quotedText) {
      const quote = document.createElement("p");
      quote.className = "settings__review-body settings__review-quote";
      quote.textContent = `Quoted${entry.quotedAuthor ? ` @${entry.quotedAuthor}` : ""}: ${entry.quotedText}`;
      item.append(quote);
    }
    if (entry.policy) {
      const policy = document.createElement("details");
      policy.className = "settings__review-policy";
      const label = document.createElement("summary");
      label.textContent = "Policy used";
      const text = document.createElement("p");
      text.textContent = entry.policy;
      policy.append(label, text);
      item.append(policy);
    }
    const actions = document.createElement("div");
    actions.className = "settings__review-test";
    const test = document.createElement("button");
    test.type = "button";
    test.className = "settings__button--secondary";
    test.textContent = "Try current policy";
    test.addEventListener("click", () => {
      const source = isX ? "x" : "reddit";
      selectTab(document.getElementById(`${source}-tab`));
      policyTests.get(source).loadPost(entry);
    });
    actions.append(test);
    item.append(actions);
    fragment.append(item);
  }
  history.replaceChildren(fragment);
}

function createPolicyTest(panel) {
  const source = panel.dataset.source;
  panel.querySelector(".settings__test-content").append(document.getElementById("policy-test-template").content.cloneNode(true));
  const find = selector => panel.querySelector(selector);
  const state = find(".settings__test-state");
  const button = find(".settings__test-run");
  const message = find(".settings__test-status");
  const result = find(".settings__test-result");
  const policy = field(source === "x" ? "xPolicy" : "policy");
  const threshold = field(source === "x" ? "xThreshold" : "threshold");
  const example = source === "x"
    ? { post: { text: "A new model just shipped!", author: "example", quotedText: "", quotedAuthor: "" } }
    : { post: { title: "New AI research breakthrough", body: "Visible text preview from the feed.", subreddit: "accelerate", voteScore: 12 } };
  state.value = JSON.stringify(example, null, 2);
  state.id = `${source}-test-state`;
  find(".settings__test-state-label").htmlFor = state.id;
  let lastResult;
  let pending = false;
  const snapshot = () => JSON.stringify([state.value, policy.value, field("model").value, field("apiKey").value]);
  const percent = value => `${(value * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;

  function open() {
    update();
    if (!panel.open) panel.showModal();
    state.focus();
  }

  document.querySelector(`.settings__test-open[aria-controls="${panel.id}"]`).addEventListener("click", open);
  find(".settings__test-close").addEventListener("click", () => panel.close());
  panel.addEventListener("click", event => {
    if (event.target !== panel) return;
    const rect = panel.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) panel.close();
  });

  function showMessage(text, error = false) {
    message.textContent = text;
    message.classList.toggle("settings__test-status--error", error);
  }

  function update() {
    result.hidden = true;
    if (pending || !lastResult) return;
    if (lastResult.snapshot !== snapshot()) {
      showMessage("Policy, state or connection changed. Test again for an updated result.");
      return;
    }
    if (!threshold.validity.valid || threshold.value === "") {
      showMessage("Enter a threshold from 0 to 100 to see the outcome.", true);
      return;
    }
    showMessage("");
    const probability = lastResult.response.probability;
    const cutoff = Number(threshold.value) / 100;
    const flagged = probability > cutoff;
    const outcome = find(".settings__review-outcome");
    outcome.textContent = flagged ? "Flagged" : "Kept";
    outcome.className = `settings__review-outcome settings__review-outcome--${flagged ? "flagged" : "kept"}`;
    find(".settings__test-probability").textContent = percent(probability);
    find(".settings__test-meter-fill").style.width = `${probability * 100}%`;
    find(".settings__test-meter-threshold").style.left = `${cutoff * 100}%`;
    find(".settings__test-comparison").textContent = flagged
      ? `Exceeds your ${percent(cutoff)} threshold. This post would be hidden in the feed.`
      : `Does not exceed your ${percent(cutoff)} threshold. This post would stay visible in the feed.`;
    find(".settings__test-sent pre").textContent = JSON.stringify(lastResult.response.state, null, 2);
    result.hidden = false;
  }

  function loadPost(entry) {
    state.value = JSON.stringify({ post: normalizePost(entry, source) }, null, 2);
    lastResult = undefined;
    result.hidden = true;
    showMessage("Loaded captured post data from Review. It may be shorter than the original feed preview.");
    open();
  }

  find(".settings__test-example").addEventListener("click", () => {
    state.value = JSON.stringify(example, null, 2);
    lastResult = undefined;
    result.hidden = true;
    showMessage("");
    state.focus();
  });
  state.addEventListener("input", () => {
    showMessage("");
    update();
  });
  policy.addEventListener("input", update);
  threshold.addEventListener("input", update);
  field("model").addEventListener("change", update);
  button.addEventListener("click", async () => {
    showMessage("");
    result.hidden = true;
    lastResult = undefined;
    let parsedState;
    try {
      try { parsedState = JSON.parse(state.value); }
      catch { throw new Error('Invalid JSON. Use double quotes and remove trailing commas. Start with {"post": {...}}.'); }
      if (!parsedState || typeof parsedState !== "object" || Array.isArray(parsedState) ||
          !parsedState.post || typeof parsedState.post !== "object" || Array.isArray(parsedState.post)) {
        throw new Error('State must be a JSON object containing a "post" object.');
      }
    } catch (error) {
      showMessage(error.message, true);
      state.focus();
      return;
    }
    if (!policy.validity.valid || !policy.value.trim()) {
      showMessage(`Enter a policy in the ${source === "x" ? "X" : "Reddit"} tab before testing.`, true);
      return;
    }
    if (!threshold.validity.valid || threshold.value === "") {
      showMessage(`Enter a threshold from 0 to 100 in the ${source === "x" ? "X" : "Reddit"} tab before testing.`, true);
      return;
    }
    const requestSnapshot = snapshot();
    pending = true;
    button.disabled = true;
    button.textContent = "Testing…";
    panel.setAttribute("aria-busy", "true");
    showMessage("Sending to Venice…");
    try {
      const response = await send({
        type: "test-policy", source, state: parsedState, policy: policy.value,
        model: field("model").value, apiKey: field("apiKey").value
      });
      lastResult = { response, snapshot: requestSnapshot };
    } catch (error) {
      showMessage(error.message, true);
    } finally {
      pending = false;
      button.disabled = false;
      button.textContent = "Test policy";
      panel.removeAttribute("aria-busy");
      update();
    }
  });
  update();
  return { update, loadPost };
}

async function load() {
  const result = await send({ type: "settings" });
  showSetupWarning(result);
  field("enabled").checked = result.settings.enabled;
  field("policy").value = result.settings.policy;
  field("threshold").value = Math.round(result.settings.threshold * 100);
  field("xPolicy").value = result.settings.xPolicy;
  field("xThreshold").value = Math.round(result.settings.xThreshold * 100);
  updateThresholds();
  selectedModel = result.settings.model;
  showModels();
  document.querySelector(".settings__key-status").textContent = result.hasApiKey ? "Key saved. Leave blank to keep it." : "No key saved. Use a dedicated inference key.";
  document.querySelector(".settings__usage").textContent = `Today: ${result.usage.requests} requests · ${result.usage.tokens.toLocaleString()} reported tokens · ${result.decisionCacheSize} cached posts`;
  document.querySelector(".settings__last-error").textContent = result.lastError;
  showStats(result.stats);
  showHistory(result.reviewHistory);
  savedForm = formSnapshot();
  updateDirty();
  for (const test of policyTests.values()) test.update();
}

function showSetupWarning(result) {
  hasSavedApiKey = result.hasApiKey;
  updateModelVisibility();
  document.querySelector(".settings__setup-warning").hidden = result.hasApiKey;
}

async function run(action) {
  status.classList.remove("settings__status--error");
  try { await action(); }
  catch (error) {
    status.classList.add("settings__status--error");
    status.textContent = error.message;
  }
}

document.querySelector(".settings__refresh").addEventListener("click", event => run(async () => {
  const button = event.currentTarget;
  selectedModel = field("model").value;
  button.disabled = true;
  status.textContent = "Fetching Venice models…";
  try {
    const response = await send({ type: "models", apiKey: field("apiKey").value });
    modelOptions = response.models;
    if (!modelOptions.some(model => model.id === selectedModel)) selectedModel = "";
    showModels();
    updateDirty();
    for (const test of policyTests.values()) test.update();
    status.textContent = modelOptions.length ? "Models refreshed. Choose one and save." : "No compatible models available.";
  } finally { button.disabled = false; }
}));

form.addEventListener("submit", event => {
  event.preventDefault();
  const invalid = form.querySelector("input:invalid, select:invalid, textarea:invalid");
  if (invalid) {
    const panel = invalid.closest('[role="tabpanel"]');
    selectTab(tabs.find(tab => tab.getAttribute("aria-controls") === panel.id));
    invalid.reportValidity();
    return;
  }
  void run(async () => {
    const settings = {};
    settings.enabled = field("enabled").checked;
    for (const name of ["model", "policy", "xPolicy"]) settings[name] = field(name).value;
    settings.threshold = Number(field("threshold").value) / 100;
    settings.xThreshold = Number(field("xThreshold").value) / 100;
    await send({ type: "save", settings, apiKey: field("apiKey").value });
    field("apiKey").value = "";
    await load();
    status.textContent = "Saved. Open feed tabs update automatically.";
  });
});

document.querySelector(".settings__remove-key").addEventListener("click", () => run(async () => {
  const current = await send({ type: "settings" });
  await send({ type: "save", settings: current.settings, removeKey: true });
  field("apiKey").value = "";
  await load();
  status.textContent = "API key removed.";
}));

document.querySelector(".settings__clear-cache").addEventListener("click", () => run(async () => {
  await send({ type: "clear-cache" });
  await load();
  status.textContent = "Decision cache cleared. Posts may need new decisions.";
}));

document.querySelector(".settings__clear-history").addEventListener("click", () => run(async () => {
  await send({ type: "clear-history" });
  await refreshStats();
  document.querySelector(".settings__overflow").open = false;
  status.textContent = "Review history cleared. Counters and cached decisions are unchanged.";
}));

document.querySelector(".settings__discard").addEventListener("click", () => run(async () => {
  field("apiKey").value = "";
  await load();
  status.textContent = "Unsaved changes discarded.";
}));

for (const panel of document.querySelectorAll(".settings__policy-test")) {
  policyTests.set(panel.dataset.source, createPolicyTest(panel));
}
void run(load);

// Refresh only review data so live updates never overwrite unsaved form edits.
async function refreshStats() {
  try {
    const result = await send({ type: "stats" });
    showStats(result.stats);
    showHistory(result.reviewHistory);
  }
  catch { /* Keep the last known counts if the extension is being reloaded. */ }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.reviewStats || changes.reviewHistory)) void refreshStats();
  if (area === "local" && changes.apiKey) {
    void send({ type: "settings" }).then(showSetupWarning).catch(() => {});
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refreshStats();
});
// Handles local midnight even when no new post is flagged.
setInterval(() => { if (!document.hidden) void refreshStats(); }, 60000);
