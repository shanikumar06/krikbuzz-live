// Minimal client for any OpenAI-compatible endpoint (Groq, Gemini, OpenRouter...).
// Every caller must cope with `null`: no key, timeout, quota or bad response.
const PROVIDERS = {
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-20b',
    extra: { reasoning_effort: 'low' },
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.5-flash-lite',
  },
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/free',
  },
};

export function createLlm({ provider, apiKey, baseUrl, model }) {
  const preset = PROVIDERS[provider] ?? {};
  const url = baseUrl || preset.baseUrl;
  const modelId = model || preset.model;
  const enabled = Boolean(url && modelId && apiKey);
  let pausedUntil = 0;
  const native = provider === 'gemini' && !baseUrl;
  const primary = (modelId || '').replace(/^models\//, '');
  const backup = 'gemini-3.1-flash-lite';
  let retryPrimaryAt = 0;
  const stats = {
    lastModel: null,
    requests: 0,
    responses: 0,
    failures: 0,
    skipped: 0,
    lastError: null,
  };
  function fail(reason, delay = 0) {
    stats.failures++;
    stats.lastError = reason;
    pausedUntil = Math.max(pausedUntil, Date.now() + delay);
    console.warn('LLM failure', reason);
    return null;
  }

  return {
    enabled,
    stats,
    paused: () => Date.now() < pausedUntil,
    async complete(system, user, { timeoutMs = 4000 } = {}) {
      if (!enabled || Date.now() < pausedUntil) {
        stats.skipped++;
        return null;
      }
      try {
        let active = Date.now() < retryPrimaryAt ? backup : primary;
        const signal = AbortSignal.timeout(timeoutMs);
        for (let attempt = 0; attempt < 2; attempt++) {
          stats.requests++;
          const endpoint = native
            ? 'https://generativelanguage.googleapis.com/v1beta/models/' +
              encodeURIComponent(active) +
              ':generateContent'
            : url + '/chat/completions';
          const res = await fetch(endpoint, {
            method: 'POST',
            signal,
            headers: {
              'content-type': 'application/json',
              ...(native
                ? { 'x-goog-api-key': apiKey.trim() }
                : { authorization: 'Bearer ' + apiKey.trim() }),
            },
            body: JSON.stringify(
              native
                ? {
                    systemInstruction: { parts: [{ text: system }] },
                    contents: [{ role: 'user', parts: [{ text: user }] }],
                    generationConfig: {
                      temperature: 0.4,
                      maxOutputTokens: 2048,
                    },
                  }
                : {
                    model: modelId,
                    messages: [
                      { role: 'system', content: system },
                      { role: 'user', content: user },
                    ],
                    temperature: 0.4,
                    max_tokens: 600,
                    ...(model ? {} : preset.extra),
                  },
            ),
          });
          const body = await res.json().catch(() => null);
          if (!res.ok) {
            const msg = body?.error?.message || '';
            const reason = /api key|api_key/i.test(msg)
              ? 'key rejected'
              : /model.*(not found|unsupported|not supported)/i.test(msg)
                ? 'unknown model'
                : 'request rejected';
            if (
              native &&
              !model &&
              !attempt && active === primary &&
              ([404, 502, 503, 504].includes(res.status) ||
                (res.status === 400 && reason === 'unknown model'))
            ) {
              stats.failures++;
              // Bound the retry to the original deadline. Respect auth and quota errors.
              retryPrimaryAt = Date.now() + 60_000;
              active = backup;
              console.warn('Gemini switching to backup', res.status, backup);
              continue;
            }
            return fail(
              'HTTP ' + res.status + ' ' + reason,
              res.status < 500 ? 60000 : 3000,
            );
          }
          const line = native
            ? body?.candidates?.[0]?.content?.parts
                ?.filter((p) => !p.thought)
                .map((p) => p.text)
                .join('')
                .trim()
            : body?.choices?.[0]?.message?.content?.trim();
          if (!line) return fail('Empty response');
          if (native && stats.lastModel !== active) console.info('Gemini response received', active);
          stats.lastModel = active;
          stats.responses++;
          return line;
        }
      } catch (err) {
        return fail(err.name);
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
