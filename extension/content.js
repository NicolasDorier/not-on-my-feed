(() => {
  const adapter = globalThis.veniceFeed;
  if (!adapter) return;
  const results = new Map();
  const marks = new Map();
  const reported = new Map();
  const pending = new Set();
  let settings;
  let hasApiKey = false;
  let generation = 0;
  let retryAt = 0;
  let timer;

  const dayKey = () => {
    const now = new Date();
    return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  };
  let reportDay = dayKey();

  const fingerprint = post => JSON.stringify([post.id, post.state]);

  function unmark(element) {
    const previous = marks.get(element);
    if (!previous) return;
    element.classList.remove("venice-post--hidden");
    previous.divider?.classList.remove("venice-post--hidden");
    marks.delete(element);
  }

  function recordDecision(post, probability, key) {
    const reportKey = JSON.stringify([key, probability, settings.threshold]);
    if (reported.get(post.id) !== reportKey) {
      reported.set(post.id, reportKey);
      const retry = () => { if (reported.get(post.id) === reportKey) reported.delete(post.id); };
      chrome.runtime.sendMessage({
        type: "record-decision", feed: adapter.feed, id: post.id,
        title: post.title, ...post.state, post: post.state,
        probability
      })
        .then(response => { if (!response?.ok) retry(); })
        .catch(retry);
    }
  }

  function mark(post) {
    if (marks.has(post.element)) return;
    post.element.classList.add("venice-post--hidden");
    const divider = post.element.nextElementSibling?.localName === "hr" ? post.element.nextElementSibling : null;
    divider?.classList.add("venice-post--hidden");
    marks.set(post.element, { divider });
  }

  function schedule(delay = 180) {
    clearTimeout(timer);
    timer = setTimeout(scan, delay);
  }

  async function requestDecision(post, key) {
    const started = generation;
    const pendingKey = `${started}:${key}`;
    pending.add(pendingKey);
    try {
      const response = await chrome.runtime.sendMessage({
        type: "request-decision", feed: adapter.feed, post: post.state
      });
      if (started !== generation) return;
      if (typeof response?.probability === "number" && Number.isFinite(response.probability) && response.probability >= 0 && response.probability <= 1) {
        results.set(key, response.probability);
        if (results.size > 2000) results.delete(results.keys().next().value);
      } else if (response?.skipped) {
        results.set(key, null);
      } else {
        retryAt = Math.max(Date.now() + 60000, response?.retryAt || 0);
      }
    } catch {
      // An extension reload invalidates the old content script. Never hide on failure.
      retryAt = Date.now() + 60000;
    } finally {
      pending.delete(pendingKey);
      schedule();
    }
  }

  function scan() {
    if (!settings) return;
    if (reportDay !== dayKey()) {
      reportDay = dayKey();
      reported.clear();
    }
    for (const element of marks.keys()) {
      if (!element.isConnected) unmark(element);
    }
    let waiting = false;
    for (const element of document.querySelectorAll(adapter.selector)) {
      const post = adapter.read(element);
      if (!post?.id || !post.title || !settings.enabled || adapter.opened(post)) {
        unmark(post?.element || element);
        continue;
      }
      const key = fingerprint(post);
      const probability = results.get(key);
      if (Number.isFinite(probability)) recordDecision(post, probability, key);
      if (Number.isFinite(probability) && probability > settings.threshold) mark(post);
      else unmark(post.element);
      if (hasApiKey && settings.model && !results.has(key) && !pending.has(`${generation}:${key}`)) {
        if (Date.now() >= retryAt) void requestDecision(post, key);
        else waiting = true;
      }
    }
    if (waiting) schedule(Math.min(2147483647, retryAt - Date.now()));
  }

  async function load() {
    // Invalidate outstanding results immediately when settings change.
    const started = ++generation;
    try {
      const response = await chrome.runtime.sendMessage({ type: "settings", feed: adapter.feed });
      if (!response?.ok || started !== generation) return;
      settings = response.settings;
      if (adapter.feed === "x") {
        settings = { ...settings, policy: settings.xPolicy, threshold: settings.xThreshold };
      }
      hasApiKey = response.hasApiKey;
      results.clear();
      reported.clear();
      retryAt = 0;
      for (const element of marks.keys()) unmark(element);
      scan();
    } catch {
      for (const element of marks.keys()) unmark(element);
    }
  }

  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "settings-changed") void load();
  });
  new MutationObserver(() => schedule()).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: adapter.attributes
  });
  window.addEventListener("popstate", () => schedule());
  // Site navigation can use pushState without changing any post nodes.
  let lastPath = location.pathname;
  setInterval(() => {
    if (lastPath !== location.pathname || reportDay !== dayKey()) {
      lastPath = location.pathname;
      schedule();
    }
  }, 1000);
  void load();
})();
