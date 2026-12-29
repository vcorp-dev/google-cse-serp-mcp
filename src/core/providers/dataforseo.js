import { fetchJsonWithRetry } from '../http.js';
import { buildEffectiveQuery } from '../validation.js';
import { ProviderAuthError, ProviderUnavailableError } from '../errors.js';

const DATAFORSEO_BASE_URL = 'https://api.dataforseo.com/v3';

const ENDPOINT_MAP = Object.freeze({
  search: '/serp/google/organic/live/advanced',
  news: '/serp/google/news/live/advanced',
  images: '/serp/google/images/live/advanced',
  shopping: '/serp/google/organic/live/advanced',
});

/**
 * Pluggable DataForSEO fallback provider.
 * Ensures zero single-supplier lock-in and resilience against Serper outages or ToS changes.
 */
export class DataForSeoProvider {
  /**
   * @param {object} config
   * @param {string} [config.login]
   * @param {string} [config.password]
   * @param {string} [config.baseUrl]
   * @param {number} [config.timeoutMs]
   * @param {number} [config.maxRetries]
   * @param {typeof fetch} [config.fetchImpl]
   * @param {(ms: number) => Promise<void>} [config.sleepImpl]
   */
  constructor(config = {}) {
    this.name = 'dataforseo';
    this.login = config.login !== undefined ? config.login : (process.env.DATAFORSEO_LOGIN || '');
    this.password = config.password !== undefined ? config.password : (process.env.DATAFORSEO_PASSWORD || '');
    this.baseUrl = (config.baseUrl || DATAFORSEO_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.maxRetries = config.maxRetries ?? 2;
    this.fetchImpl = config.fetchImpl || globalThis.fetch;
    this.sleepImpl = config.sleepImpl;
  }

  isConfigured() {
    return Boolean(this.login && this.login.trim() && this.password && this.password.trim());
  }

  /**
   * Execute a normalized search request against DataForSEO SERP API.
   * @param {ReturnType<import('../validation.js').normalizeSearchParams>} params
   * @param {{ capDepthAt10?: boolean }} [execOptions]
   */
  async search(params, execOptions = {}) {
    if (!this.isConfigured()) {
      throw new ProviderAuthError(
        'DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD are not configured.',
        this.name,
        401,
      );
    }

    const endpoint = ENDPOINT_MAP[params.searchType] || ENDPOINT_MAP.search;
    const effectiveQuery = buildEffectiveQuery(params);

    const isCse = params.mode === 'cse';
    const maxDepth = execOptions.capDepthAt10 ? 10 : 100;
    const rawDepth = isCse
      ? params.start - 1 + params.num
      : params.page * params.num;
    const depth = Math.min(maxDepth, Math.max(10, rawDepth));

    /** @type {Record<string, any>} */
    const task = {
      keyword: effectiveQuery,
      language_code: params.hl || 'en',
      location_name: params.location || countryCodeToLocationName(params.gl),
      depth,
    };

    if (params.tbs) {
      task.search_param = `tbs=${encodeURIComponent(params.tbs)}`;
    }

    const authToken = Buffer.from(`${this.login.trim()}:${this.password.trim()}`).toString('base64');

    const { data, attempts, latencyMs } = await fetchJsonWithRetry(`${this.baseUrl}${endpoint}`, {
      provider: this.name,
      method: 'POST',
      headers: {
        Authorization: `Basic ${authToken}`,
      },
      body: [task],
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      fetchImpl: this.fetchImpl,
      sleepImpl: this.sleepImpl,
    });

    if (data?.status_code && data.status_code !== 20000) {
      throw new ProviderUnavailableError(
        `DataForSEO API error (${data.status_code}): ${data.status_message || 'Unknown error'}`,
        this.name,
        502,
      );
    }

    const firstTask = data?.tasks?.[0];
    if (firstTask?.status_code && firstTask.status_code !== 20000) {
      throw new ProviderUnavailableError(
        `DataForSEO task error (${firstTask.status_code}): ${firstTask.status_message || 'Unknown error'}`,
        this.name,
        502,
      );
    }

    const result = firstTask?.result?.[0] || {};
    return normalizeDataForSeoResponse(result, {
      params,
      effectiveQuery,
      depth,
      attempts,
      latencyMs,
      cost: firstTask?.cost,
    });
  }
}

const COUNTRY_LOCATION_MAP = Object.freeze({
  us: 'United States',
  gb: 'United Kingdom',
  uk: 'United Kingdom',
  ca: 'Canada',
  au: 'Australia',
  de: 'Germany',
  fr: 'France',
  es: 'Spain',
  it: 'Italy',
  br: 'Brazil',
  mx: 'Mexico',
  in: 'India',
  jp: 'Japan',
  nl: 'Netherlands',
  se: 'Sweden',
  ch: 'Switzerland',
});

function countryCodeToLocationName(gl) {
  if (!gl) return 'United States';
  return COUNTRY_LOCATION_MAP[gl.toLowerCase()] || 'United States';
}

/**
 * Normalize DataForSEO SERP result into canonical internal representation.
 */
export function normalizeDataForSeoResponse(result, ctx) {
  const { params, effectiveQuery, depth = params.num, attempts, latencyMs, cost } = ctx;
  const items = Array.isArray(result.items) ? result.items : [];

  const startOffset = params.mode === 'cse' ? params.start - 1 : (params.page - 1) * params.num;

  const organicAll = items
    .filter((i) => i.type === 'organic')
    .map((i, idx) => ({
      position: i.rank_group ?? idx + 1,
      title: i.title || '',
      link: i.url || '',
      snippet: i.description || '',
      date: i.timestamp || undefined,
      rating: i.rating?.value ?? undefined,
      ratingCount: i.rating?.votes_count ?? undefined,
      sitelinks: Array.isArray(i.links)
        ? i.links.map((l) => ({ title: l.title || '', link: l.url || '' }))
        : undefined,
    }));

  const imagesAll = items
    .filter((i) => i.type === 'images_element' || i.type === 'images')
    .flatMap((i) => (Array.isArray(i.items) ? i.items : [i]))
    .map((img, idx) => ({
      position: idx + 1,
      title: img.title || img.alt || '',
      imageUrl: img.source_url || img.url || '',
      thumbnailUrl: img.encoded_image || img.url || undefined,
      source: img.domain || '',
      domain: img.domain || '',
      link: img.url || img.source_url || '',
    }));

  const newsAll = items
    .filter((i) => i.type === 'news_search' || i.type === 'top_stories_element')
    .map((n, idx) => ({
      position: n.rank_group ?? idx + 1,
      title: n.title || '',
      link: n.url || '',
      snippet: n.snippet || n.description || '',
      date: n.time_published || n.timestamp || undefined,
      source: n.source || n.domain || undefined,
      imageUrl: n.image_url || undefined,
    }));

  const kgItem = items.find((i) => i.type === 'knowledge_graph');
  const knowledgeGraph = kgItem
    ? {
        title: kgItem.title || '',
        type: kgItem.subtitle || undefined,
        website: kgItem.url || undefined,
        imageUrl: kgItem.image_url || undefined,
        description: kgItem.description || undefined,
      }
    : undefined;

  const featuredSnippet = items.find((i) => i.type === 'featured_snippet' || i.type === 'answer_box');
  const answerBox = featuredSnippet
    ? {
        title: featuredSnippet.title || undefined,
        snippet: featuredSnippet.description || undefined,
        link: featuredSnippet.url || undefined,
      }
    : undefined;

  const paaBlock = items.find((i) => i.type === 'people_also_ask');
  const peopleAlsoAsk = Array.isArray(paaBlock?.items)
    ? paaBlock.items.map((q) => ({
        question: q.title || '',
        snippet: q.expanded_element?.[0]?.description || '',
        title: q.expanded_element?.[0]?.title || '',
        link: q.expanded_element?.[0]?.url || '',
      }))
    : [];

  const relatedBlock = items.find((i) => i.type === 'related_searches');
  const relatedSearches = Array.isArray(relatedBlock?.items)
    ? relatedBlock.items.filter((x) => typeof x === 'string')
    : [];

  const organic = organicAll.slice(startOffset, startOffset + params.num);
  const images = imagesAll.slice(startOffset, startOffset + params.num);
  const news = newsAll.slice(startOffset, startOffset + params.num);

  return {
    provider: 'dataforseo',
    attempts,
    latencyMs,
    effectiveQuery,
    searchParameters: {
      q: effectiveQuery,
      gl: params.gl,
      hl: params.hl,
      type: params.searchType,
    },
    totalResults:
      result.se_results_count !== undefined
        ? String(result.se_results_count)
        : String(organicAll.length),
    correctedQuery: result.spell?.keyword || undefined,
    organic,
    images,
    news,
    shopping: [],
    knowledgeGraph,
    answerBox,
    peopleAlsoAsk,
    relatedSearches,
    topStories: [],
    credits: cost ?? 1,
    creditsUsed: Math.max(1, Math.ceil(depth / 10)),
    hasMore: organicAll.length > startOffset + params.num,
  };
}
