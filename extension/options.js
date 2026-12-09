const form = document.querySelector(".settings__form");
const field = name => form.elements.namedItem(name);
const status = document.querySelector(".settings__status");
let selectedModel = "";
let modelOptions = [];
let historySignature = "";
let recentHistory = [];
let reviewFilter = "all";
const expandedHistory = new Set();
let savedForm = "";

const formSnapshot = () => JSON.stringify([...new FormData(form)]);
function updateDirty() {
  document.querySelector(".settings__actions").hidden = formSnapshot() === savedForm;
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
  history.replaceState(null, "", tab.id === "settings-tab" ? "#settings" : "#review");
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
selectTab(location.hash === "#settings" ? tabs[1] : tabs[0]);
form.addEventListener("input", updateDirty);
form.addEventListener("change", updateDirty);
document.querySelectorAll(".settings__filter").forEach(button => {
  button.addEventListener("click", () => {
    reviewFilter = button.dataset.kind;
    document.querySelectorAll(".settings__filter").forEach(filter => filter.setAttribute("aria-pressed", String(filter === button)));
    historySignature = "";
    showHistory(recentHistory);
  });
});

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

function showStats(flagged) {
  document.querySelector(".settings__flagged-today").textContent = flagged.today.all.toLocaleString();
  document.querySelector(".settings__flagged-total").textContent = flagged.total.all.toLocaleString();
  document.querySelectorAll(".settings__count").forEach(cell => {
    cell.textContent = flagged[cell.dataset.period][cell.dataset.kind].toLocaleString();
  });
  document.querySelector(".settings__stats-date").textContent = `Today: ${flagged.date} · local timezone · updates automatically`;
}

function showHistory(entries) {
  recentHistory = entries;
  const signature = JSON.stringify(entries);
  if (signature === historySignature) return;
  historySignature = signature;
  const history = document.querySelector(".settings__history");
  const fragment = document.createDocumentFragment();
  const reasons = { doom: "Negative", antis: "Smug / about AI opponents", score: "0 votes or fewer" };
  const modes = { remove: "Removed", stub: "Collapsed", tag: "Tag only" };
  const percent = value => typeof value === "number" ? `${Math.round(value * 100)}%` : "not available";
  const filtered = entries.filter(entry => reviewFilter === "all" || entry.kind === reviewFilter);
  if (!filtered.length) {
    const empty = document.createElement("p");
    empty.className = "settings__history-empty";
    empty.textContent = entries.length ? "No flagged posts match this filter." : "No review history yet. Flagged posts will appear here as you browse Reddit.";
    fragment.append(empty);
  }
  for (const entry of filtered) {
    const item = document.createElement("details");
    item.className = "settings__review-item";
    const key = `${entry.date}:${entry.id}`;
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
    const link = document.createElement("a");
    link.className = "settings__review-link";
    // Never use a URL supplied by the page; the worker validated this Reddit post ID.
    link.href = `https://www.reddit.com/comments/${encodeURIComponent(entry.id.replace(/^t3_/, ""))}/`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = entry.title;
    heading.append(link);
    const reason = document.createElement("span");
    reason.className = "settings__review-reason";
    reason.textContent = { doom: "Negative", antis: "Smug", score: "Zero score" }[entry.kind];
    const probability = document.createElement("span");
    probability.className = "settings__review-probability";
    probability.textContent = entry.kind === "score" ? `Score ${entry.voteScore ?? "?"}` : percent(entry.probability);
    summary.append(heading, reason, probability);
    const meta = document.createElement("p");
    meta.className = "settings__review-meta";
    meta.textContent = [
      entry.subreddit ? `r/${entry.subreddit}` : "Reddit",
      new Date(entry.flaggedAt).toLocaleString(),
      reasons[entry.kind], modes[entry.mode],
      entry.kind === "score" ? "No AI classification" : `${entry.model} · threshold ${percent(entry.threshold)}`
    ].join(" · ");
    const scores = document.createElement("p");
    scores.className = "settings__review-scores";
    scores.textContent = entry.kind === "score"
      ? `Vote score: ${entry.voteScore ?? "not available"}`
      : `Negative: ${percent(entry.scores?.doom)} · Smug / opponents: ${percent(entry.scores?.antis)} · Flag probability: ${percent(entry.probability)}`;
    const body = document.createElement("p");
    body.className = "settings__review-body";
    body.textContent = entry.body || "No body preview was visible in the feed.";
    item.append(summary, meta, scores, body);
    fragment.append(item);
  }
  history.replaceChildren(fragment);
}

async function load() {
  const result = await send({ type: "settings" });
  for (const name of ["enabled", "hideDoom", "hideAntis", "hideZeroScore"]) field(name).checked = result.settings[name];
  field("mode").value = result.settings.mode;
  field("threshold").value = Math.round(result.settings.threshold * 100);
  field("subreddits").value = result.settings.subreddits.join(", ");
  selectedModel = result.settings.model;
  showModels();
  document.querySelector(".settings__key-status").textContent = result.hasApiKey ? "Key saved. Leave blank to keep it." : "No key saved. Use a dedicated inference key.";
  document.querySelector(".settings__usage").textContent = `Today: ${result.usage.requests} requests · ${result.usage.tokens.toLocaleString()} reported tokens · ${result.cacheSize} cached posts`;
  document.querySelector(".settings__last-error").textContent = result.lastError;
  showStats(result.flagged);
  showHistory(result.recentFlags);
  savedForm = formSnapshot();
  updateDirty();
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
    status.textContent = modelOptions.length ? "Models refreshed. Choose one and save." : "No compatible models available.";
  } finally { button.disabled = false; }
}));

form.addEventListener("submit", event => {
  event.preventDefault();
  void run(async () => {
    const settings = {};
    for (const name of ["enabled", "hideDoom", "hideAntis", "hideZeroScore"]) settings[name] = field(name).checked;
    for (const name of ["model", "subreddits", "mode"]) settings[name] = field(name).value;
    settings.threshold = Number(field("threshold").value) / 100;
    await send({ type: "save", settings, apiKey: field("apiKey").value });
    field("apiKey").value = "";
    await load();
    status.textContent = "Saved. Open Reddit tabs update automatically.";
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
  status.textContent = "Cache cleared. Posts may be classified again.";
}));

document.querySelector(".settings__clear-history").addEventListener("click", () => run(async () => {
  await send({ type: "clear-history" });
  await refreshStats();
  document.querySelector(".settings__overflow").open = false;
  status.textContent = "Review history cleared. Counters and cached classifications are unchanged.";
}));

document.querySelector(".settings__discard").addEventListener("click", () => run(async () => {
  field("apiKey").value = "";
  await load();
  status.textContent = "Unsaved changes discarded.";
}));

void run(load);

// Refresh only review data so live updates never overwrite unsaved form edits.
async function refreshStats() {
  try {
    const result = await send({ type: "stats" });
    showStats(result.flagged);
    showHistory(result.recentFlags);
  }
  catch { /* Keep the last known counts if the extension is being reloaded. */ }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.flagStats || changes.recentFlags)) void refreshStats();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refreshStats();
});
// Handles local midnight even when no new post is flagged.
setInterval(() => { if (!document.hidden) void refreshStats(); }, 60000);
