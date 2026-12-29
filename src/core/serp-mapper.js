/**
 * Rich structured Google SERP mapper (`mode: "serp"`).
 * Exposes organic results, knowledgeGraph, answerBox, peopleAlsoAsk,
 * relatedSearches, topStories, images, news, and shopping in a clean normalized schema.
 */

/**
 * @param {ReturnType<import('./providers/serper.js').normalizeSerperResponse> & { fallbackUsed?: boolean, primaryError?: any }} canonical
 * @param {ReturnType<import('./validation.js').normalizeSearchParams>} params
 */
export function mapToSerpResponse(canonical, params) {
  return {
    mode: 'serp',
    query: params.q,
    effectiveQuery: canonical.effectiveQuery,
    searchType: params.searchType,
    provider: canonical.provider,
    fallbackUsed: Boolean(canonical.fallbackUsed),
    ...(canonical.primaryError ? { primaryError: canonical.primaryError } : {}),
    attempts: canonical.attempts,
    latencyMs: canonical.latencyMs,
    searchParameters: {
      q: params.q,
      gl: params.gl || null,
      hl: params.hl || null,
      location: params.location || null,
      page: params.page,
      start: params.start,
      num: params.num,
      tbs: params.tbs || null,
      siteSearch: params.siteSearch || null,
      dateRestrict: params.dateRestrict || null,
    },
    searchInformation: {
      totalResults: String(canonical.totalResults ?? '0'),
      searchTimeSeconds: Math.max(0.01, Number(((canonical.latencyMs || 100) / 1000).toFixed(4))),
      ...(canonical.correctedQuery ? { correctedQuery: canonical.correctedQuery } : {}),
    },
    organic: canonical.organic || [],
    ...(canonical.knowledgeGraph ? { knowledgeGraph: canonical.knowledgeGraph } : {}),
    ...(canonical.answerBox ? { answerBox: canonical.answerBox } : {}),
    peopleAlsoAsk: canonical.peopleAlsoAsk || [],
    relatedSearches: canonical.relatedSearches || [],
    ...(canonical.topStories?.length ? { topStories: canonical.topStories } : {}),
    ...(canonical.images?.length ? { images: canonical.images } : {}),
    ...(canonical.news?.length ? { news: canonical.news } : {}),
    ...(canonical.shopping?.length ? { shopping: canonical.shopping } : {}),
  };
}
