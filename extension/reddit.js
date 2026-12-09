(() => {
  const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  globalThis.veniceFeed = {
    platform: "reddit",
    selector: "shreddit-post, .thing.link",
    attributes: ["score", "data-score", "post-title", "subreddit-name", "subreddit-prefixed-name", "data-subreddit", "id", "data-fullname"],
    read(element) {
      const modern = element.localName === "shreddit-post";
      const rawScore = element.getAttribute(modern ? "score" : "data-score");
      const score = rawScore !== null && rawScore.trim() !== "" ? Number(rawScore) : NaN;
      const state = {
        subreddit: text(modern ? element.getAttribute("subreddit-prefixed-name") || element.getAttribute("subreddit-name") : element.getAttribute("data-subreddit"), 100).replace(/^r\//i, "").toLowerCase(),
        title: text(modern ? element.getAttribute("post-title") || element.querySelector("[slot='title']")?.textContent : element.querySelector("a.title")?.textContent, 300),
        body: text(element.querySelector(modern ? "[slot='text-body']" : ".expando .md")?.textContent, 500),
        voteScore: Number.isFinite(score) ? score : null
      };
      return {
        element: modern && element.parentElement?.localName === "article" ? element.parentElement : element,
        id: element.getAttribute(modern ? "id" : "data-fullname") || "",
        state, title: state.title
      };
    },
    opened(post) {
      const segments = location.pathname.toLowerCase().split("/");
      const index = segments.indexOf("comments");
      return index >= 0 && segments[index + 1] === post.id.replace(/^t3_/, "").toLowerCase();
    }
  };
})();
