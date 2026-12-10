import { availableModels, buildRequest, parseProbability } from "./core.js";

const BASE_URL = "https://api.venice.ai/api/v1";

async function request(path, apiKey, body, fetcher) {
  let response;
  try {
    response = await fetcher(`${BASE_URL}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(25000),
      credentials: "omit",
      redirect: "error",
      cache: "no-store"
    });
  } catch {
    throw new Error("Venice request failed or timed out. Posts remain visible.");
  }
  if (!response.ok) {
    const messages = {
      401: "Venice rejected the API key.",
      402: "Your Venice balance is insufficient.",
      403: "Venice denied access. Check the key permissions and model access.",
      400: "Venice rejected the request. Refresh the model list or select another model.",
      404: "The Venice model is unavailable. Refresh the model list.",
      429: "Venice rate limit reached. Requests are paused temporarily."
    };
    const error = new Error(messages[response.status] || `Venice request failed (HTTP ${response.status}).`);
    // Honor both forms of Retry-After; a minimum cooldown also covers providers that omit it.
    const retry = response.headers.get("Retry-After");
    const seconds = retry?.trim() ? Number(retry) : NaN;
    error.retryMs = Math.min(86400000, Math.max(60000, Number.isFinite(seconds) ? seconds * 1000 : (Date.parse(retry) - Date.now()) || 60000));
    throw error;
  }
  try {
    return await response.json();
  } catch {
    throw new Error("Venice returned an unreadable response.");
  }
}

export async function listModels(apiKey = "", fetcher = fetch) {
  return availableModels(await request("/models?type=decision", apiKey, null, fetcher));
}

export async function requestDecision(post, settings, apiKey, fetcher = fetch) {
  const response = await request("/decisions", apiKey, buildRequest(post, settings.model, settings.policy, settings.source), fetcher);
  return {
    probability: parseProbability(response),
    tokens: (Number(response.usage?.input_tokens) || 0) + (Number(response.usage?.output_tokens) || 0)
  };
}
