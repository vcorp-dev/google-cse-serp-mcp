import { executeSearch } from '../core/search-service.js';
import { SearchError, ValidationError } from '../core/errors.js';

export const PPE_EVENT_NAME = 'serp-page';
export const FREE_TIER_DEMO_CAP = 5;

/**
 * Extract ordered query list from Actor input (`q` and/or `queries`).
 * @param {Record<string, any>} input
 * @returns {string[]}
 */
export function extractQueries(input = {}) {
  const list = [];
  if (typeof input.q === 'string' && input.q.trim()) {
    list.push(input.q.trim());
  }
  if (Array.isArray(input.queries)) {
    for (const item of input.queries) {
      if (typeof item === 'string' && item.trim()) {
        list.push(item.trim());
      }
    }
  }
  return list;
}

/**
 * Core Apify Actor runner with accurate credit-based PPE charging,
 * BYOK upstream charge waiver, free-tier API-cost protection,
 * bounded concurrency, and structured error reporting.
 *
 * @param {object} deps
 * @param {Record<string, any>} deps.input
 * @param {object} deps.actorApi
 * @param {(data: any) => Promise<void>} deps.actorApi.pushData
 * @param {(key: string, value: any) => Promise<void>} deps.actorApi.setValue
 * @param {(opts: { eventName: string, count?: number }) => Promise<{ eventChargeLimitReached?: boolean } | void>} [deps.actorApi.charge]
 * @param {(msg: string) => void} [deps.log]
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [deps.env]
 * @param {typeof executeSearch} [deps.executeSearchFn]
 */
export async function runActor({
  input = {},
  actorApi,
  log = (msg) => process.stdout.write(`${msg}\n`),
  env = process.env,
  executeSearchFn = executeSearch,
}) {
  const startedAt = Date.now();
  const rawQueries = extractQueries(input);

  if (rawQueries.length === 0) {
    throw new ValidationError('Actor input must provide at least one search query in `queries` (or `q`).');
  }

  const hasByokSerper = Boolean(typeof input.serperApiKey === 'string' && input.serperApiKey.trim());
  const hasByokDataForSeo = Boolean(
    typeof input.dataforseoLogin === 'string' &&
      input.dataforseoLogin.trim() &&
      typeof input.dataforseoPassword === 'string' &&
      input.dataforseoPassword.trim(),
  );
  const hasByok = hasByokSerper || hasByokDataForSeo;

  const isAtHome = env.APIFY_IS_AT_HOME === '1' || env.APIFY_IS_AT_HOME === 'true';
  const isPaying = env.APIFY_USER_IS_PAYING === 'true';

  // Free-plan protection: prevent free-tier runs from burning paid upstream Serper/DataForSEO credits
  let queries = rawQueries;
  let freeTierCapped = false;
  if (isAtHome && !isPaying && !hasByok && rawQueries.length > FREE_TIER_DEMO_CAP) {
    queries = rawQueries.slice(0, FREE_TIER_DEMO_CAP);
    freeTierCapped = true;
    log(
      `[WARN] Free-tier demo cap applied (${FREE_TIER_DEMO_CAP} of ${rawQueries.length} queries). ` +
        'Upgrade to a paid Apify plan or provide your own SERPER_API_KEY (BYOK) for unlimited batches.',
    );
  }

  const maxConcurrency = Math.min(20, Math.max(1, Number(input.maxConcurrency) || 5));
  // Strict BYOK isolation: when user supplies any BYOK credentials, NEVER fall back to host env keys
  const searchOptions = {
    serperApiKey: hasByok
      ? (hasByokSerper ? input.serperApiKey.trim() : '')
      : (env.SERPER_API_KEY || ''),
    dataforseoLogin: hasByok
      ? (hasByokDataForSeo ? input.dataforseoLogin.trim() : '')
      : (env.DATAFORSEO_LOGIN || ''),
    dataforseoPassword: hasByok
      ? (hasByokDataForSeo ? input.dataforseoPassword.trim() : '')
      : (env.DATAFORSEO_PASSWORD || ''),
    allowExplicitDataForSeo: hasByokDataForSeo,
    timeoutMs: input.timeoutMs !== undefined ? Number(input.timeoutMs) : 10_000,
    maxRetries: input.maxRetries !== undefined ? Number(input.maxRetries) : 3,
  };

  const mode = input.mode || 'cse';
  let succeeded = 0;
  let failed = 0;
  let chargedEvents = 0;
  let chargeLimitReached = false;
  let nextIdx = 0;
  const providersUsed = new Set();

  async function worker() {
    while (true) {
      if (chargeLimitReached) return;
      const idx = nextIdx++;
      if (idx >= queries.length) return;

      const query = queries[idx];
      const requestParams = {
        mode,
        q: query,
        searchType: input.searchType,
        start: input.start,
        page: input.page,
        num: input.num,
        gl: input.gl,
        hl: input.hl,
        lr: input.lr,
        cr: input.cr,
        location: input.location,
        siteSearch: input.siteSearch,
        siteSearchFilter: input.siteSearchFilter,
        dateRestrict: input.dateRestrict,
        tbs: input.tbs,
        exactTerms: input.exactTerms,
        excludeTerms: input.excludeTerms,
        orTerms: input.orTerms,
        fileType: input.fileType,
        safe: input.safe,
        cx: input.cx,
        autocorrect: input.autocorrect,
        provider: input.provider || 'auto',
      };

      try {
        const result = await executeSearchFn(requestParams, searchOptions);
        providersUsed.add(result.meta.provider);

        // Charge exact creditsUsed (e.g. num > 10 = 2+ serp-page events).
        // Waive serp-page upstream charge when user supplies BYOK credentials.
        if (!hasByok && typeof actorApi.charge === 'function') {
          const chargeCount = Math.max(1, Number(result.meta.creditsUsed) || 1);
          const chargeRes = await actorApi.charge({
            eventName: PPE_EVENT_NAME,
            count: chargeCount,
          });
          chargedEvents += chargeCount;
          if (chargeRes?.eventChargeLimitReached) {
            chargeLimitReached = true;
            log('[INFO] Apify Actor maxTotalChargeUsd / event charge limit reached. Stopping cleanly.');
          }
        }

        await actorApi.pushData(result.data);
        succeeded += 1;
      } catch (err) {
        failed += 1;
        const errorPayload =
          err instanceof SearchError
            ? err.toJSON()
            : {
                error: {
                  code: 500,
                  message: err?.message || String(err),
                  errors: [
                    {
                      message: err?.message || String(err),
                      domain: 'global',
                      reason: 'internalError',
                    },
                  ],
                  status: 'INTERNAL',
                },
              };

        log(`[ERROR] Query "${query}" failed: ${errorPayload.error.message}`);
        await actorApi.pushData({
          query,
          mode,
          ...errorPayload,
        });
      }
    }
  }

  const workers = Array.from({ length: Math.min(maxConcurrency, queries.length) }, () => worker());
  await Promise.all(workers);

  const summary = {
    mode,
    requestedQueries: rawQueries.length,
    processedQueries: succeeded + failed,
    succeededQueries: succeeded,
    failedQueries: failed,
    failureRate: succeeded + failed > 0 ? Number((failed / (succeeded + failed)).toFixed(4)) : 0,
    chargedEvents,
    chargeEventName: PPE_EVENT_NAME,
    chargeLimitReached,
    freeTierCapped,
    byokUsed: hasByok,
    byokChargeWaived: hasByok,
    providersUsed: [...providersUsed],
    durationMs: Date.now() - startedAt,
  };

  await actorApi.setValue('RUN_SUMMARY', summary);
  log(`[INFO] Run complete: ${succeeded}/${queries.length} succeeded (${failed} failed) in ${summary.durationMs}ms.`);
  return summary;
}
