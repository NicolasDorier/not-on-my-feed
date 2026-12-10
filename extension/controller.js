import { cacheKey, clean, localDate, normalizePost, normalizeSettings, normalizeSource } from "./core.js";
import { requestDecision, listModels } from "./venice.js";

const emptyCounts = () => ({ all: 0 });

// Serialize storage operations only; Venice requests run concurrently.
export function createController(storage, api = { requestDecision, listModels }, now = () => Date.now()) {
  let queue = Promise.resolve();

  function serialize(action) {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  }

  async function handle(message, trusted) {
    const saved = await storage.get(null);
    const settings = normalizeSettings(saved.settings);
    // Accept the old source field and message names at the compatibility boundary.
    const source = normalizeSource(message.source ?? message.platform);
    const type = { classify: "request-decision", decision: "record-decision" }[message.type] || message.type;
    const filtering = source === "x"
      ? { ...settings, source, policy: settings.xPolicy, threshold: settings.xThreshold }
      : settings;
    const day = localDate(new Date(now()));
    const usage = saved.usage?.date === day ? saved.usage : { date: day, requests: 0, tokens: 0 };
    const stats = saved.flagStats?.date === day ? saved.flagStats : {
      date: day, today: emptyCounts(), total: saved.flagStats?.total || emptyCounts(), seen: {}
    };
    // Keep historical storage/wire names so existing settings and Review survive updates.
    const reviewHistory = Array.isArray(saved.recentFlags) ? saved.recentFlags : [];
    // Seed upgrades from known daily flags and retained activity, not API usage
    // (which includes failures and repeated decision requests for the same post).
    stats.scannedSeen ||= Object.fromEntries([
      ...Object.keys(stats.seen),
      ...reviewHistory.filter(entry => entry.date === day).map(entry => entry.id)
    ].map(id => [id, true]));
    const flagged = {
      date: day, today: stats.today, total: stats.total,
      scannedToday: Math.max(stats.today.all, Object.keys(stats.scannedSeen).length)
    };
    if (message.type === "settings") {
      // Older open tabs still expect the pre-X settings fields.
      if (!trusted && message.platform === "twitter") {
        return { settings: { ...settings, twitterPolicy: settings.xPolicy, twitterThreshold: settings.xThreshold }, hasApiKey: Boolean(saved.apiKey) };
      }
      return { settings, hasApiKey: Boolean(saved.apiKey), ...(trusted ? { flagged, recentFlags: reviewHistory, usage, lastError: saved.lastError || "", cacheSize: Object.keys(saved.cache || {}).length } : {}) };
    }
    if (message.type === "stats" && trusted) return { flagged, recentFlags: reviewHistory };
    if (message.type === "clear-history" && trusted) {
      await storage.set({ recentFlags: [], flagStats: stats });
      return {};
    }
    if (type === "flagged" || type === "record-decision") {
      const id = String(message.id || "").toLowerCase();
      // Reject reports from obsolete deterministic/category content scripts.
      if (message.kind !== undefined && message.kind !== "ai") return { skipped: true };
      if (!filtering.enabled || !(source === "x" ? /^tw_[0-9]{1,25}$/ : /^t3_[a-z0-9]{1,20}$/).test(id)) return { skipped: true };
      const validProbability = typeof message.probability === "number" && Number.isFinite(message.probability) && message.probability >= 0 && message.probability <= 1;
      if (type === "record-decision" && !validProbability) return { skipped: true };
      const isFlagged = type === "flagged" || message.probability > filtering.threshold;
      const update = {};
      if (!Object.hasOwn(stats.scannedSeen, id)) {
        stats.scannedSeen[id] = true;
        update.flagStats = stats;
      }
      if (isFlagged && !Object.hasOwn(stats.seen, id)) {
        stats.seen[id] = true;
        for (const counts of [stats.today, stats.total]) {
          counts.all += 1;
        }
        update.flagStats = stats;
      }
      const title = clean(message.title, 300);
      const previous = reviewHistory.find(entry => entry.id === id && entry.date === day);
      if (title && (!previous || type === "record-decision")) {
        const probability = value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
        const entry = {
          id, date: day, flaggedAt: now(), title, // Legacy timestamp covers kept outcomes too.
          body: clean(message.body, 500),
          ...(source === "x" ? {
            platform: "twitter", ...normalizePost(message.post, source) // Historical Review storage format.
          } : {}),
          subreddit: clean(message.subreddit, 100).toLowerCase().replace(/[^a-z0-9_]/g, ""),
          probability: probability(message.probability),
          voteScore: typeof message.voteScore === "number" && Number.isFinite(message.voteScore) ? message.voteScore : null,
          mode: isFlagged ? "remove" : "keep",
          flagged: isFlagged,
          model: settings.model,
          threshold: filtering.threshold,
          policy: filtering.policy
        };
        // Keep one daily row per post; changed decisions or outcomes move to the top.
        const unchanged = previous && ["title", "body", "subreddit", "probability", "voteScore", "flagged", "model", "threshold", "policy", "text", "author", "quotedText", "quotedAuthor"].every(key => previous[key] === entry[key]);
        if (!unchanged) update.recentFlags = [entry, ...reviewHistory.filter(item => item.id !== id || item.date !== day)].slice(0, 100);
      }
      if (Object.keys(update).length) await storage.set(update);
      return {};
    }
    if (message.type === "save" && trusted) {
      const update = { settings: normalizeSettings(message.settings), cooldownUntil: 0, lastError: "" };
      if (typeof message.apiKey === "string" && message.apiKey.trim()) update.apiKey = message.apiKey.trim();
      if (message.removeKey === true) update.apiKey = "";
      await storage.set(update);
      return {};
    }
    if (message.type === "models" && trusted) {
      const key = typeof message.apiKey === "string" && message.apiKey.trim() || saved.apiKey || "";
      return async () => ({ models: await api.listModels(key) });
    }
    if (message.type === "clear-cache" && trusted) {
      await storage.set({ cache: {} });
      return {};
    }
    if (type !== "request-decision") throw new Error("Unsupported request.");
    const post = normalizePost(message.post, source);
    if (!filtering.enabled || !(source === "x" ? post.text || post.quotedText : post.title)) return { skipped: true };
    if (!saved.apiKey || !settings.model) return { skipped: true };
    const key = await cacheKey(post, settings.model, filtering.policy, source);
    const cache = saved.cache || {};
    if (Object.hasOwn(cache, key)) return { probability: cache[key] };
    if (saved.cooldownUntil > now()) return { error: saved.lastError, retryAt: saved.cooldownUntil };
    usage.requests += 1;
    await storage.set({ usage, lastError: "", cooldownUntil: 0 });
    // Release the storage queue before starting network I/O.
    return async () => {
      try {
        const result = await api.requestDecision(post, filtering, saved.apiKey);
        await serialize(async () => {
          const latest = await storage.get(null);
          const cache = latest.cache || {};
          cache[key] = result.probability;
          const keys = Object.keys(cache);
          for (const old of keys.slice(0, Math.max(0, keys.length - 3000))) delete cache[old];
          const update = { cache };
          if (latest.usage?.date === day) {
            update.usage = { ...latest.usage, tokens: latest.usage.tokens + result.tokens };
          }
          // A concurrent success must not erase another request's cooldown.
          await storage.set(update);
        });
        return { probability: result.probability };
      } catch (error) {
        const retryAt = await serialize(async () => {
          const latest = await storage.get(null);
          const retryAt = Math.max(latest.cooldownUntil || 0, now() + (error.retryMs || 60000));
          await storage.set({ lastError: error.message, cooldownUntil: retryAt });
          return retryAt;
        });
        return { error: error.message, retryAt };
      }
    };
  }

  return async (message, trusted = false) => {
    const result = await serialize(() => handle(message, trusted));
    return typeof result === "function" ? result() : result;
  };
}
