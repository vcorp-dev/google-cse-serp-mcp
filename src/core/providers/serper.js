import { fetchJsonWithRetry } from '../http.js';
import { buildEffectiveQuery } from '../validation.js';
import { ProviderAuthError } from '../errors.js';

const SERPER_BASE_URL = 'https://google.serper.dev';

const ENDPOINT_MAP = Object.freeze({
  search: '/search',
  news: '/news',
  images: '/images',
  shopping: '/shopping',
});

/**
 * Normalize Serper.dev responses into the canonical internal SERP representation.
 */
export class SerperProvider {
  /**
   * @param {object} config
   * @param {string} [config.apiKey]
   * @param {string} [config.baseUrl]
   * @param {number} [config.timeoutMs]
   * @param {number} [config.maxRetries]
   * @param {typeof fetch} [config.fetchImpl]
   * @param {(ms: number) => Promise<void>} [config.sleepImpl]
   */
  constructor(config = {}) {
    this.name = 'serper';
    this.apiKey = config.apiKey !== undefined ? config.apiKey : (process.env.SERPER_API_KEY || '');
    this.baseUrl = (config.baseUrl || SERPER_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? 10_000;
    this.maxRetries = config.maxRetries ?? 3;
    this.fetchImpl = config.fetchImpl || globalThis.fetch;
    this.sleepImpl = config.sleepImpl;
  }

  isConfigured() {
    return Boolean(this.apiKey && this.apiKey.trim());
  }

  /**
   * Execute a normalized search request against Serper.dev.
   * @param {ReturnType<import('../validation.js').normalizeSearchParams>} params
   */
  async search(params) {
    if (!this.isConfigured()) {
      throw new ProviderAuthError('SERPER_API_KEY is not configured.', this.name, 401);
    }

    const endpoint = ENDPOINT_MAP[params.searchType] || '/search';
    const effectiveQuery = buildEffectiveQuery(params);

    // Handle arbitrary CSE start/num offsets accurately in a single call
    const isCse = params.mode === 'cse';
    const page = isCse ? Math.floor((params.start - 1) / 10) + 1 : params.page;
    const offsetInPage = isCse ? (params.start - 1) % 10 : 0;
    const requestNum = isCse
      ? Math.min(100, Math.max(10, offsetInPage + params.num))
      : params.num;

    /** @type {Record<string, any>} */
    const payload = {
      q: effectiveQuery,
      num: requestNum,
      page,
      autocorrect: params.autocorrect,
    };

    if (params.gl) payload.gl = params.gl;
    if (params.hl) payload.hl = params.hl;
    if (params.location) payload.location = params.location;
    if (params.tbs) payload.tbs = params.tbs;

    const { data, attempts, latencyMs } = await fetchJsonWithRetry(`${this.baseUrl}${endpoint}`, {
      provider: this.name,
      method: 'POST',
      headers: {
        'X-API-KEY': this.apiKey.trim(),
      },
      body: payload,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      fetchImpl: this.fetchImpl,
      sleepImpl: this.sleepImpl,
    });

    return normalizeSerperResponse(data, {
      params,
      effectiveQuery,
      offsetInPage,
      requestNum,
      attempts,
      latencyMs,
    });
  }
}

/**
 * Convert raw Serper JSON into canonical internal search result.
 */
export function normalizeSerperResponse(data, ctx) {
  const { params, effectiveQuery, offsetInPage, requestNum = params.num, attempts, latencyMs } = ctx;

  const rawOrganic = Array.isArray(data.organic) ? data.organic : [];
  const rawImages = Array.isArray(data.images) ? data.images : [];
  const rawNews = Array.isArray(data.news) ? data.news : [];
  const rawShopping = Array.isArray(data.shopping) ? data.shopping : [];

  const sliceItems = (arr) =>
    params.mode === 'cse' ? arr.slice(offsetInPage, offsetInPage + params.num) : arr.slice(0, params.num);

  const organic = sliceItems(rawOrganic).map((item, idx) => ({
    position: item.position ?? params.start + idx,
    title: item.title || '',
    link: item.link || '',
    snippet: item.snippet || '',
    date: item.date || undefined,
    imageUrl: item.imageUrl || undefined,
    rating: item.rating ?? undefined,
    ratingCount: item.ratingCount ?? undefined,
    priceRange: item.priceRange || undefined,
    attributes: item.attributes || undefined,
    sitelinks: Array.isArray(item.sitelinks)
      ? item.sitelinks.map((s) => ({
          title: s.title || '',
          link: s.link || '',
        }))
      : undefined,
  }));

  const images = sliceItems(rawImages).map((img, idx) => ({
    position: img.position ?? params.start + idx,
    title: img.title || '',
    imageUrl: img.imageUrl || '',
    imageWidth: img.imageWidth ?? undefined,
    imageHeight: img.imageHeight ?? undefined,
    thumbnailUrl: img.thumbnailUrl || undefined,
    thumbnailWidth: img.thumbnailWidth ?? undefined,
    thumbnailHeight: img.thumbnailHeight ?? undefined,
    source: img.source || '',
    domain: img.domain || '',
    link: img.link || img.imageUrl || '',
  }));

  const news = sliceItems(rawNews).map((item, idx) => ({
    position: item.position ?? params.start + idx,
    title: item.title || '',
    link: item.link || '',
    snippet: item.snippet || '',
    date: item.date || undefined,
    source: item.source || undefined,
    imageUrl: item.imageUrl || undefined,
  }));

  const shopping = sliceItems(rawShopping).map((item, idx) => ({
    position: item.position ?? params.start + idx,
    title: item.title || '',
    source: item.source || '',
    link: item.link || '',
    price: item.price || undefined,
    delivery: item.delivery || undefined,
    imageUrl: item.imageUrl || undefined,
    rating: item.rating ?? undefined,
    ratingCount: item.ratingCount ?? undefined,
    productId: item.productId || undefined,
  }));

  const knowledgeGraph = data.knowledgeGraph
    ? {
        title: data.knowledgeGraph.title || '',
        type: data.knowledgeGraph.type || undefined,
        website: data.knowledgeGraph.website || undefined,
        imageUrl: data.knowledgeGraph.imageUrl || undefined,
        description: data.knowledgeGraph.description || undefined,
        descriptionSource: data.knowledgeGraph.descriptionSource || undefined,
        descriptionLink: data.knowledgeGraph.descriptionLink || undefined,
        attributes: data.knowledgeGraph.attributes || undefined,
      }
    : undefined;

  const answerBox = data.answerBox
    ? {
        title: data.answerBox.title || undefined,
        answer: data.answerBox.answer || undefined,
        snippet: data.answerBox.snippet || undefined,
        snippetHighlighted: Array.isArray(data.answerBox.snippetHighlighted)
          ? data.answerBox.snippetHighlighted
          : undefined,
        link: data.answerBox.link || undefined,
      }
    : undefined;

  const peopleAlsoAsk = Array.isArray(data.peopleAlsoAsk)
    ? data.peopleAlsoAsk.map((q) => ({
        question: q.question || '',
        snippet: q.snippet || '',
        title: q.title || '',
        link: q.link || '',
      }))
    : [];

  const relatedSearches = Array.isArray(data.relatedSearches)
    ? data.relatedSearches.map((r) => (typeof r === 'string' ? r : r.query || '')).filter(Boolean)
    : [];

  const topStories = Array.isArray(data.topStories)
    ? data.topStories.map((s) => ({
        title: s.title || '',
        link: s.link || '',
        source: s.source || undefined,
        date: s.date || undefined,
        imageUrl: s.imageUrl || undefined,
      }))
    : [];

  const totalResultsEstimate =
    data.searchInformation?.totalResults !== undefined
      ? String(data.searchInformation.totalResults)
      : organic.length > 0 || images.length > 0 || news.length > 0
        ? String(Math.max(100, (params.start - 1 + organic.length) * 100))
        : '0';

  const correctedQuery =
    data.searchParameters?.q &&
    data.searchParameters.q !== effectiveQuery &&
    data.searchParameters.autocorrect
      ? data.searchParameters.q
      : undefined;

  const activeRaw =
    params.searchType === 'images'
      ? rawImages
      : params.searchType === 'news'
        ? rawNews
        : params.searchType === 'shopping'
          ? rawShopping
          : rawOrganic;

  const activeSliced =
    params.searchType === 'images'
      ? images
      : params.searchType === 'news'
        ? news
        : params.searchType === 'shopping'
          ? shopping
          : organic;

  // Account for offsetInPage so misaligned start/num never triggers infinite nextPage loops
  const hasMore =
    params.mode === 'cse'
      ? activeRaw.length > offsetInPage + params.num ||
        (activeSliced.length === params.num && activeRaw.length >= requestNum)
      : activeRaw.length >= params.num;

  // Serper charges 1 credit for <=10 results and >=2 credits when num > 10
  const billablePages = requestNum > 10 ? Math.ceil(requestNum / 10) : 1;
  const creditsUsed = Math.max(Number(data.credits) || 1, billablePages);

  return {
    provider: 'serper',
    attempts,
    latencyMs,
    effectiveQuery,
    searchParameters: data.searchParameters || {
      q: effectiveQuery,
      gl: params.gl,
      hl: params.hl,
      type: params.searchType,
    },
    totalResults: totalResultsEstimate,
    correctedQuery,
    organic,
    images,
    news,
    shopping,
    knowledgeGraph,
    answerBox,
    peopleAlsoAsk,
    relatedSearches,
    topStories,
    credits: creditsUsed,
    creditsUsed,
    hasMore,
  };
}
