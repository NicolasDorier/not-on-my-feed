import { createController } from "./controller.js";

const ready = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
const handle = createController(chrome.storage.local);

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const trusted = sender.url?.startsWith(chrome.runtime.getURL(""));
  let source;
  try {
    const url = new URL(sender.url);
    if (url.protocol === "https:") {
      if (url.hostname === "reddit.com" || url.hostname.endsWith(".reddit.com")) source = "reddit";
      if (["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(url.hostname)) source = "x";
    }
  } catch { /* Only extension pages and supported content scripts are accepted. */ }
  // Legacy message names remain accepted for content scripts in older open tabs.
  if (!trusted && (!source || !["settings", "request-decision", "record-decision", "classify", "flagged", "decision"].includes(message?.type))) return false;
  ready.then(() => handle(trusted ? message : { ...message, source }, trusted)).then(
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
