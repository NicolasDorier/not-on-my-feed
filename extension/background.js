import { createController } from "./controller.js";

const ready = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
const handle = createController(chrome.storage.local);

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const trusted = sender.url?.startsWith(chrome.runtime.getURL(""));
  let reddit = false;
  try {
    const url = new URL(sender.url);
    reddit = url.protocol === "https:" && (url.hostname === "reddit.com" || url.hostname.endsWith(".reddit.com"));
  } catch { /* Only extension pages and Reddit content scripts are accepted. */ }
  if (!trusted && (!reddit || !["settings", "classify", "flagged", "decision"].includes(message?.type))) return false;
  ready.then(() => handle(message, trusted)).then(
    result => sendResponse({ ok: true, ...result }),
    error => sendResponse({ ok: false, error: error.message || "Could not process the request." })
  );
  return true;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !["settings", "apiKey", "cache"].some(key => key in changes)) return;
  // Cache writes happen after every inference; only broadcast explicit cache clears.
  if (!changes.settings && !changes.apiKey && Object.keys(changes.cache?.newValue || {}).length) return;
  chrome.tabs.query({}).then(tabs => {
    for (const tab of tabs) {
      if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, { type: "settings-changed" }).catch(() => {});
    }
  }).catch(() => {});
});
