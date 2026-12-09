(() => {
  const results = new Map();
  const revealed = new Set();
  const marks = new Map();
  const reported = new Set();
  const labels = { doom: "Negative", antis: "Smug or about AI opponents", score: "0 votes or fewer" };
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

  const fingerprint = post => JSON.stringify([post.id, post.subreddit, post.title, post.body]);
  const opened = post => {
    const segments = location.pathname.toLowerCase().split("/");
    const index = segments.indexOf("comments");
    return index >= 0 && segments[index + 1] === post.id.replace(/^t3_/, "").toLowerCase();
  };

  function unmark(element) {
    const previous = marks.get(element);
    if (!previous) return;
    element.classList.remove("venice-post--hidden", "venice-post--tagged");
    previous.marker?.remove();
    previous.divider?.classList.remove("venice-post--hidden");
    marks.delete(element);
  }

  function mark(post, verdict) {
    // Count what is actually flagged, including cached decisions and tag-only mode.
    // The background worker also deduplicates across tabs and page reloads.
    if (!reported.has(post.id)) {
      reported.add(post.id);
      chrome.runtime.sendMessage({
        type: "flagged", id: post.id, kind: verdict.kind, subreddit: post.subreddit,
        title: post.title, body: post.body, voteScore: post.score,
        probability: verdict.kind === "score" ? null : verdict.score,
        scores: verdict.kind === "score" ? null : results.get(fingerprint(post)),
        mode: settings.mode
      })
        .then(response => { if (!response?.ok) reported.delete(post.id); })
        .catch(() => { reported.delete(post.id); });
    }
    const signature = JSON.stringify([settings.mode, verdict]);
    if (marks.get(post.element)?.signature === signature) return;
    unmark(post.element);
    const hidden = settings.mode !== "tag";
    post.element.classList.add(hidden ? "venice-post--hidden" : "venice-post--tagged");
    const divider = hidden && post.element.nextElementSibling?.localName === "hr" ? post.element.nextElementSibling : null;
    divider?.classList.add("venice-post--hidden");
    let marker;
    if (settings.mode !== "remove") {
      marker = document.createElement("div");
      marker.className = `venice-filter venice-filter--${settings.mode}`;
      const label = document.createElement("span");
      label.className = "venice-filter__label";
      const probability = verdict.kind === "score" ? "" : ` · probability ${Math.round(verdict.score * 100)}%`;
      label.textContent = `${settings.mode === "tag" ? "Would hide" : "Hidden"}: ${labels[verdict.kind]}${probability}`;
      marker.append(label);
      const button = document.createElement("button");
      button.className = "venice-filter__show";
      button.type = "button";
      button.textContent = settings.mode === "tag" ? "Keep visible" : "Show";
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        revealed.add(post.id);
        unmark(post.element);
      });
      marker.append(button);
      post.element.before(marker);
    }
    marks.set(post.element, { signature, marker, divider });
  }

  function verdict(scores) {
    const candidates = [];
    if (settings.hideDoom && Number.isFinite(scores?.doom)) candidates.push({ kind: "doom", score: scores.doom });
    if (settings.hideAntis && Number.isFinite(scores?.antis)) candidates.push({ kind: "antis", score: scores.antis });
    return candidates.sort((a, b) => b.score - a.score).find(item => item.score >= settings.threshold);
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
        post: { title: post.title, body: post.body, subreddit: post.subreddit }
      });
      if (started !== generation) return;
      if (response?.scores) {
        results.set(key, response.scores);
        if (results.size > 2000) results.delete(results.keys().next().value);
      } else if (response?.skipped) {
        results.set(key, {});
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
    for (const [element, previous] of marks) {
      if (!element.isConnected) {
        previous.marker?.remove();
        marks.delete(element);
      }
    }
    let next;
    for (const element of document.querySelectorAll("shreddit-post, .thing.link")) {
      const post = read(element);
      if (!post.id || !post.title || !settings.enabled || opened(post) || revealed.has(post.id)) {
        unmark(post.element);
        continue;
      }
      if (settings.hideZeroScore && post.score !== null && post.score <= 0) {
        mark(post, { kind: "score", score: 1 });
        continue;
      }
      const key = fingerprint(post);
      const eligible = settings.subreddits.includes(post.subreddit) && (settings.hideDoom || settings.hideAntis);
      const reason = eligible ? verdict(results.get(key)) : null;
      if (reason) mark(post, reason);
      else unmark(post.element);
      if (eligible && hasApiKey && settings.model && !results.has(key) && !next) next = { post, key };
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
