(() => {
  const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  function visibleText(node, max) {
    if (!node) return "";
    const copy = node.cloneNode(true);
    for (const image of copy.querySelectorAll("img[alt]")) image.replaceWith(image.alt);
    return text(copy.textContent, max);
  }

  globalThis.veniceFeed = {
    platform: "twitter",
    selector: 'article[data-testid="tweet"]',
    attributes: ["href", "data-testid", "alt"],
    read(article) {
      // The author's timestamp identifies the original tweet even in a repost.
      // Never take an arbitrary status link: it could belong to a quoted tweet.
      const header = [...article.querySelectorAll('[data-testid="User-Name"]')]
        .find(node => node.closest("article") === article && !node.closest('[role="link"]'));
      const link = header?.querySelector("time")?.closest("a");
      let status;
      try {
        const url = new URL(link.getAttribute("href"), location.origin);
        if (["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(url.hostname) && url.protocol === "https:") {
          status = url.pathname.match(/^\/([a-z0-9_]{1,15})\/status\/([0-9]{1,25})\/?$/i);
        }
      } catch { /* Incomplete or unfamiliar markup stays visible. */ }
      if (!status) return null;
      const nodes = [...article.querySelectorAll('[data-testid="tweetText"]')];
      const own = nodes.find(node => node.closest("article") === article && !node.closest('[role="link"]'));
      const quote = nodes.find(node => node !== own);
      const quoteContainer = quote?.closest('[role="link"], article');
      const quotedHandle = quoteContainer !== article
        ? quoteContainer?.querySelector('[data-testid="User-Name"] a[href]')?.getAttribute("href")?.match(/^\/([a-z0-9_]{1,15})\/?$/i)?.[1] || ""
        : "";
      const state = {
        text: visibleText(own, 2000),
        author: status[1],
        quotedText: visibleText(quote, 1000),
        quotedAuthor: quotedHandle
      };
      if (!state.text && !state.quotedText) return null;
      return {
        element: article,
        id: `tw_${status[2]}`,
        state,
        title: text(state.text || state.quotedText, 300)
      };
    },
    opened(post) {
      const status = location.pathname.match(/\/status\/([0-9]+)(?:\/|$)/);
      return status?.[1] === post.id.slice(3);
    }
  };
})();
