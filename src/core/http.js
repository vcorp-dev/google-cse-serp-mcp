import {
  ProviderAuthError,
  ProviderUnavailableError,
  RateLimitError,
  SearchError,
  TimeoutError,
} from './errors.js';

/**
 * Sleep helper.
 * @param {number} ms
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Parse Retry-After header (seconds or HTTP-date) into milliseconds.
 * @param {string | null} headerValue
 * @returns {number | undefined}
 */
export function parseRetryAfterMs(headerValue) {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 30_000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? Math.min(delta, 30_000) : 0;
  }
  return undefined;
}

/**
 * Compute exponential backoff with jitter.
 * @param {number} attempt 0-based retry index
 * @param {number} baseDelayMs
 * @param {number} maxDelayMs
 */
export function computeBackoffMs(attempt, baseDelayMs = 300, maxDelayMs = 5000) {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  const jitter = Math.floor(Math.random() * Math.max(50, exp * 0.35));
  return Math.min(maxDelayMs, exp + jitter);
}

/**
 * Execute an HTTP JSON request with strict per-attempt timeout and exponential backoff retries.
 * Non-retryable 4xx responses fail fast on the first attempt without looping.
 *
 * @param {string} url
 * @param {object} options
 * @param {string} options.provider
 * @param {string} [options.method]
 * @param {Record<string, string>} [options.headers]
 * @param {unknown} [options.body]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxRetries]
 * @param {number} [options.baseDelayMs]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(ms: number) => Promise<void>} [options.sleepImpl]
 * @returns {Promise<{ data: any, status: number, attempts: number, latencyMs: number }>}
 */
export async function fetchJsonWithRetry(url, options) {
  const {
    provider,
    method = 'POST',
    headers = {},
    body,
    timeoutMs = 10_000,
    maxRetries = 3,
    baseDelayMs = 300,
    fetchImpl = globalThis.fetch,
    sleepImpl = sleep,
  } = options;

  const startedAt = Date.now();
  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timer);

      const text = await response.text();
      let parsed;
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = { raw: text };
      }

      if (response.ok) {
        return {
          data: parsed,
          status: response.status,
          attempts: attempt + 1,
          latencyMs: Date.now() - startedAt,
        };
      }

      if (response.status === 401 || response.status === 403) {
        throw new ProviderAuthError(
          parsed?.message || `Provider "${provider}" rejected credentials (HTTP ${response.status}).`,
          provider,
          response.status,
        );
      }

      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
        lastError = new RateLimitError(
          parsed?.message || `Provider "${provider}" rate limited the request (HTTP 429).`,
          provider,
          retryAfterMs,
        );
        if (attempt < maxRetries) {
          await sleepImpl(retryAfterMs ?? computeBackoffMs(attempt, baseDelayMs));
          continue;
        }
        throw lastError;
      }

      if (response.status >= 500 || response.status === 408) {
        lastError = new ProviderUnavailableError(
          parsed?.message || `Provider "${provider}" returned HTTP ${response.status}.`,
          provider,
          response.status,
          { body: parsed },
          true,
        );
        if (attempt < maxRetries) {
          await sleepImpl(computeBackoffMs(attempt, baseDelayMs));
          continue;
        }
        throw lastError;
      }

      // Non-retryable 4xx (e.g. 400, 404, 422): fail fast on attempt 1
      throw new ProviderUnavailableError(
        parsed?.message || `Provider "${provider}" returned HTTP ${response.status}.`,
        provider,
        response.status,
        { body: parsed },
        false,
      );
    } catch (err) {
      clearTimeout(timer);

      // Never retry non-retryable SearchErrors (400, 401, 403, etc.)
      if (err instanceof SearchError && !err.retryable) {
        throw err;
      }
      if (err instanceof SearchError) {
        // Retryable SearchError already exhausted retries above
        throw err;
      }

      const isAbort = err?.name === 'AbortError' || err?.name === 'TimeoutError';
      lastError = isAbort
        ? new TimeoutError(`Provider "${provider}" timed out after ${timeoutMs}ms.`, provider, timeoutMs)
        : new ProviderUnavailableError(
            `Network error calling "${provider}": ${err?.message || String(err)}`,
            provider,
            502,
            undefined,
            true,
          );

      if (attempt < maxRetries) {
        await sleepImpl(computeBackoffMs(attempt, baseDelayMs));
        continue;
      }
      throw lastError;
    }
  }

  throw lastError || new ProviderUnavailableError(`Provider "${provider}" failed after retries.`, provider);
}
