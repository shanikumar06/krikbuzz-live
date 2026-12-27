// Minimal client for any OpenAI-compatible endpoint (Groq, Gemini, OpenRouter...).
// Every caller must cope with `null`: no key, timeout, quota or bad response.
const PROVIDERS = {
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-20b', extra: { reasoning_effort: 'low' } },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
};

export function createLlm({ provider, apiKey, baseUrl, model }) {
  const preset = PROVIDERS[provider] ?? {};
  const url = baseUrl || preset.baseUrl;
  const modelId = model || preset.model;
  const enabled = Boolean(url && modelId && apiKey);
  let pausedUntil = 0;

  return {
    enabled,
    async complete(system, user, { timeoutMs = 4000 } = {}) {
      if (!enabled || Date.now() < pausedUntil) return null;
      try {
        const res = await fetch(`${url}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model: modelId,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            temperature: 0.4,
            max_tokens: 600,
            ...(model ? {} : preset.extra),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          // Back off on quota or auth errors instead of hammering the provider.
          if ([401, 403, 429].includes(res.status)) pausedUntil = Date.now() + 60_000;
          console.warn(`llm request failed with HTTP ${res.status}`);
          return null;
        }
        const body = await res.json();
        return body.choices?.[0]?.message?.content?.trim() || null;
      } catch (err) {
        console.warn('llm request failed:', err.name);
        return null;
      }
    },
  };
}

export function parseJson(text) {
  const match = text?.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}
