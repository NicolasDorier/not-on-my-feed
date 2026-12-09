import { cacheKey, clean, localDate, normalizePost, normalizeSettings } from "./core.js";
import { classifyPost, listModels } from "./venice.js";

const emptyCounts = () => ({ all: 0, doom: 0, antis: 0, score: 0 });

// Serialize all operations, including settings writes, across every tab.
export function createController(storage, api = { classifyPost, listModels }, now = () => Date.now()) {
  let queue = Promise.resolve();

  async function handle(message, trusted) {
    const saved = await storage.get(null);
    const settings = normalizeSettings(saved.settings);
    const day = localDate(new Date(now()));
    const usage = saved.usage?.date === day ? saved.usage : { date: day, requests: 0, tokens: 0 };
    const stats = saved.flagStats?.date === day ? saved.flagStats : {
      date: day, today: emptyCounts(), total: saved.flagStats?.total || emptyCounts(), seen: {}
    };
    const flagged = { date: day, today: stats.today, total: stats.total };
    const recentFlags = Array.isArray(saved.recentFlags) ? saved.recentFlags : [];
    if (message.type === "settings") {
      return { settings, hasApiKey: Boolean(saved.apiKey), ...(trusted ? { flagged, recentFlags, usage, lastError: saved.lastError || "", cacheSize: Object.keys(saved.cache || {}).length } : {}) };
    }
    if (message.type === "stats" && trusted) return { flagged, recentFlags };
    if (message.type === "clear-history" && trusted) {
      await storage.set({ recentFlags: [] });
      return {};
    }
    if (message.type === "flagged") {
      const id = String(message.id || "").toLowerCase();
      const kind = message.kind;
      const allowed = {
        doom: settings.hideDoom,
        antis: settings.hideAntis,
        score: settings.hideZeroScore
      };
      if (!settings.enabled || !/^t3_[a-z0-9]{1,20}$/.test(id) || !Object.hasOwn(allowed, kind) || !allowed[kind]) return { skipped: true };
      if (kind !== "score" && !settings.subreddits.includes(String(message.subreddit || "").toLowerCase())) return { skipped: true };
      const update = {};
      if (!Object.hasOwn(stats.seen, id)) {
        stats.seen[id] = true;
        for (const counts of [stats.today, stats.total]) {
          counts.all += 1;
          counts[kind] += 1;
        }
        update.flagStats = stats;
      }
      const title = clean(message.title, 300);
      if (title && !recentFlags.some(entry => entry.id === id && entry.date === day)) {
        const probability = value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
        const scores = kind === "score" ? null : {
          doom: probability(message.scores?.doom),
          antis: probability(message.scores?.antis)
        };
        const entry = {
          id, date: day, flaggedAt: now(), kind, title,
          body: clean(message.body, 500),
          subreddit: clean(message.subreddit, 100).toLowerCase().replace(/[^a-z0-9_]/g, ""),
          probability: kind === "score" ? null : probability(message.probability),
          scores,
          voteScore: typeof message.voteScore === "number" && Number.isFinite(message.voteScore) ? message.voteScore : null,
          mode: ["remove", "stub", "tag"].includes(message.mode) ? message.mode : settings.mode,
          model: kind === "score" ? "" : settings.model,
          threshold: kind === "score" ? null : settings.threshold
        };
        update.recentFlags = [entry, ...recentFlags].slice(0, 100);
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
      return { models: await api.listModels(key) };
    }
    if (message.type === "clear-cache" && trusted) {
      await storage.set({ cache: {} });
      return {};
    }
    if (message.type !== "classify") throw new Error("Unsupported request.");
    const post = normalizePost(message.post);
    if (!settings.enabled || !post.title || !settings.subreddits.includes(post.subreddit) || (!settings.hideDoom && !settings.hideAntis)) return { skipped: true };
    if (!saved.apiKey || !settings.model) return { skipped: true };
    const key = await cacheKey(post, settings.model);
    const cache = saved.cache || {};
    if (cache[key]) return { scores: cache[key] };
    if (saved.cooldownUntil > now()) return { error: saved.lastError, retryAt: saved.cooldownUntil };
    usage.requests += 1;
    await storage.set({ usage });
    try {
      const result = await api.classifyPost(post, settings, saved.apiKey);
      cache[key] = result.scores;
      const keys = Object.keys(cache);
      for (const old of keys.slice(0, Math.max(0, keys.length - 3000))) delete cache[old];
      usage.tokens += result.tokens;
      await storage.set({ cache, usage, lastError: "", cooldownUntil: 0 });
      return { scores: result.scores };
    } catch (error) {
      const retryAt = now() + (error.retryMs || 60000);
      await storage.set({ lastError: error.message, cooldownUntil: retryAt });
      return { error: error.message, retryAt };
    }
  }

  return (message, trusted = false) => {
    const result = queue.then(() => handle(message, trusted));
    queue = result.catch(() => {});
    return result;
  };
}
