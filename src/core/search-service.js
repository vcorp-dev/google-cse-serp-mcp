import { normalizeSearchParams } from './validation.js';
import { ProviderRouter } from './providers/index.js';
import { mapToCseResponse } from './cse-mapper.js';
import { mapToSerpResponse } from './serp-mapper.js';

/**
 * Execute a single validated search request and return either:
 *  - exact `customsearch/v1` JSON (`mode: "cse"`)
 *  - rich structured SERP JSON (`mode: "serp"`)
 *
 * @param {Record<string, any>} rawParams
 * @param {object} [options]
 * @param {string} [options.serperApiKey]
 * @param {string} [options.dataforseoLogin]
 * @param {string} [options.dataforseoPassword]
 * @param {boolean} [options.allowExplicitDataForSeo]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxRetries]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(ms: number) => Promise<void>} [options.sleepImpl]
 * @param {ProviderRouter} [options.router]
 */
export async function executeSearch(rawParams, options = {}) {
  const params = normalizeSearchParams(rawParams);
  const router = options.router || new ProviderRouter(options);
  const canonical = await router.search(params);

  const data =
    params.mode === 'cse'
      ? mapToCseResponse(canonical, params)
      : mapToSerpResponse(canonical, params);

  return {
    data,
    meta: {
      mode: params.mode,
      provider: canonical.provider,
      fallbackUsed: Boolean(canonical.fallbackUsed),
      attempts: canonical.attempts,
      latencyMs: canonical.latencyMs,
      creditsUsed: canonical.creditsUsed ?? 1,
      query: params.q,
    },
  };
}
