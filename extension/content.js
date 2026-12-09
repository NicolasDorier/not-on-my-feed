(() => {
  const results = new Map();
  const marks = new Map();
  const reported = new Map();
  let settings;
  let hasApiKey = false;
  let generation = 0;
  let busy = false;
  let retryAt = 0;
  let timer;

  const dayKey = () => {
    const now = new Date();
    return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  };
  let reportDay = dayKey();

  const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  function read(element) {
    const modern = element.localName === "shreddit-post";
    const rawScore = element.getAttribute(modern ? "score" : "data-score");
    const score = rawScore !== null && rawScore.trim() !== "" ? Number(rawScore) : NaN;
    return {
      element: modern && element.parentElement?.localName === "article" ? element.parentElement : element,
      id: element.getAttribute(modern ? "id" : "data-fullname") || "",
      subreddit: text(modern ? element.getAttribute("subreddit-prefixed-name") || element.getAttribute("subreddit-name") : element.getAttribute("data-subreddit"), 100).replace(/^r\//i, "").toLowerCase(),
      title: text(modern ? element.getAttribute("post-title") || element.querySelector("[slot='title']")?.textContent : element.querySelector("a.title")?.textContent, 300),
      body: text(element.querySelector(modern ? "[slot='text-body']" : ".expando .md")?.textContent, 500),
      score: Number.isFinite(score) ? score : null
    };
  }

  const fingerprint = post => JSON.stringify([post.id, post.subreddit, post.title, post.body, post.score]);
  const opened = post => {
    const segments = location.pathname.toLowerCase().split("/");
    const index = segments.indexOf("comments");
    return index >= 0 && segments[index + 1] === post.id.replace(/^t3_/, "").toLowerCase();
  };

  function unmark(element) {
    const previous = marks.get(element);
    if (!previous) return;
    element.classList.remove("venice-post--hidden");
    previous.divider?.classList.remove("venice-post--hidden");
    marks.delete(element);
  }

  function report(post, probability, key) {
    const reportKey = JSON.stringify([key, probability, settings.threshold]);
    if (reported.get(post.id) !== reportKey) {
      reported.set(post.id, reportKey);
      const retry = () => { if (reported.get(post.id) === reportKey) reported.delete(post.id); };
      chrome.runtime.sendMessage({
        type: "decision", id: post.id, subreddit: post.subreddit,
        title: post.title, body: post.body, voteScore: post.score,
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

  async function classify(post, key) {
    busy = true;
    const started = generation;
    try {
      const response = await chrome.runtime.sendMessage({
        type: "classify",
        post: { title: post.title, body: post.body, subreddit: post.subreddit, voteScore: post.score }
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
      busy = false;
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
    let next;
    for (const element of document.querySelectorAll("shreddit-post, .thing.link")) {
      const post = read(element);
      if (!post.id || !post.title || !settings.enabled || opened(post)) {
        unmark(post.element);
        continue;
      }
      const key = fingerprint(post);
      const probability = results.get(key);
      if (Number.isFinite(probability)) report(post, probability, key);
      if (Number.isFinite(probability) && probability > settings.threshold) mark(post);
      else unmark(post.element);
      if (hasApiKey && settings.model && !results.has(key) && !next) next = { post, key };
    }
    if (next && !busy) {
      if (Date.now() >= retryAt) void classify(next.post, next.key);
      else schedule(Math.min(2147483647, retryAt - Date.now()));
    }
  }

  async function load() {
    // Invalidate outstanding results immediately when settings change.
    const started = ++generation;
    try {
      const response = await chrome.runtime.sendMessage({ type: "settings" });
      if (!response?.ok || started !== generation) return;
      settings = response.settings;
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
    attributes: true,
    attributeFilter: ["score", "data-score", "post-title", "subreddit-name", "subreddit-prefixed-name", "data-subreddit", "id", "data-fullname"]
  });
  window.addEventListener("popstate", () => schedule());
  // Reddit's SPA can use pushState without changing any post nodes.
  let lastPath = location.pathname;
  setInterval(() => {
    if (lastPath !== location.pathname || reportDay !== dayKey()) {
      lastPath = location.pathname;
      schedule();
    }
  }, 1000);
  void load();
})();
