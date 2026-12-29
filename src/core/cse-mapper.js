/**
 * Exact drop-in mapper from canonical internal SERP results to the
 * Google Custom Search JSON API (customsearch/v1) response schema.
 */

const CSE_URL_TEMPLATE =
  'https://www.googleapis.com/customsearch/v1?q={searchTerms}&num={count?}&start={startIndex?}&lr={language?}&safe={safe?}&cx={cx?}&sort={sort?}&filter={filter?}&gl={gl?}&cr={cr?}&googlehost={googleHost?}&c2coff={disableCnTwTranslation?}&hq={hq?}&hl={hl?}&siteSearch={siteSearch?}&siteSearchFilter={siteSearchFilter?}&exactTerms={exactTerms?}&excludeTerms={excludeTerms?}&linkSite={linkSite?}&orTerms={orTerms?}&dateRestrict={dateRestrict?}&lowRange={lowRange?}&highRange={highRange?}&searchType={searchType}&fileType={fileType?}&rights={rights?}&imgSize={imgSize?}&imgType={imgType?}&imgColorType={imgColorType?}&imgDominantColor={imgDominantColor?}&alt=json';

/**
 * Escape HTML special characters safely.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Highlight query terms with `<b>...</b>` tags in HTML-escaped text, matching Google CSE behavior.
 * @param {string} text
 * @param {string} query
 * @returns {string}
 */
export function highlightTermsHtml(text, query) {
  const escaped = escapeHtml(text);
  if (!query) return escaped;

  const terms = query
    .replace(/["()]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^(site:|filetype:|inurl:|intitle:|-)/i.test(t) && t.toUpperCase() !== 'OR');

  if (terms.length === 0) return escaped;

  // Deduplicate and sort longest first to avoid partial overlaps
  const unique = [...new Set(terms.map((t) => t.toLowerCase()))].sort((a, b) => b.length - a.length);
  const pattern = unique.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const regex = new RegExp(`\\b(${pattern})\\b`, 'gi');
  return escaped.replace(regex, '<b>$1</b>');
}

/**
 * Extract hostname (displayLink) safely from a URL.
 * @param {string} urlStr
 * @returns {string}
 */
export function extractDisplayLink(urlStr) {
  try {
    return new URL(urlStr).hostname;
  } catch {
    return String(urlStr || '').replace(/^https?:\/\//i, '').split('/')[0] || '';
  }
}

/**
 * Build Google CSE `formattedUrl` (strips trailing slash on root paths when appropriate).
 * @param {string} urlStr
 * @returns {string}
 */
export function formatUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const decodedPath = decodeURI(parsed.pathname);
    return `${parsed.protocol}//${parsed.host}${decodedPath === '/' && !parsed.search ? '' : decodedPath}${parsed.search}`;
  } catch {
    return String(urlStr || '');
  }
}

/**
 * Format total results string with commas (e.g., "1234000" -> "1,234,000").
 * @param {string | number} total
 * @returns {string}
 */
export function formatTotalResults(total) {
  const num = Number(total);
  if (!Number.isFinite(num)) return String(total ?? '0');
  return num.toLocaleString('en-US');
}

/**
 * Build a CSE query descriptor entry for `queries.request` / `nextPage` / `previousPage`.
 */
function buildQueryDescriptor(params, { totalResults, count, startIndex }) {
  /** @type {Record<string, any>} */
  const desc = {
    title: `Google Custom Search - ${params.q}`,
    totalResults: String(totalResults),
    searchTerms: params.q,
    count,
    startIndex,
    inputEncoding: 'utf8',
    outputEncoding: 'utf8',
    safe: params.safe || 'off',
  };

  if (params.cx) desc.cx = params.cx;
  if (params.gl) desc.gl = params.gl;
  if (params.hl) desc.hl = params.hl;
  if (params.lr) desc.language = params.lr;
  if (params.cr) desc.cr = params.cr;
  if (params.siteSearch) {
    desc.siteSearch = params.siteSearch;
    desc.siteSearchFilter = params.siteSearchFilter || 'i';
  }
  if (params.dateRestrict) desc.dateRestrict = params.dateRestrict;
  if (params.exactTerms) desc.exactTerms = params.exactTerms;
  if (params.excludeTerms) desc.excludeTerms = params.excludeTerms;
  if (params.orTerms) desc.orTerms = params.orTerms;
  if (params.fileType) desc.fileType = params.fileType;
  if (params.searchType === 'images') desc.searchType = 'image';

  return desc;
}

/**
 * Build CSE `pagemap` object from available organic result metadata.
 */
function buildPagemap(item) {
  /** @type {Record<string, any>} */
  const pagemap = {
    metatags: [
      {
        'og:title': item.title,
        'og:url': item.link,
        ...(item.snippet ? { 'og:description': item.snippet } : {}),
        ...(item.date ? { 'article:published_time': item.date } : {}),
        ...(item.imageUrl ? { 'og:image': item.imageUrl } : {}),
      },
    ],
  };

  if (item.imageUrl) {
    pagemap.cse_thumbnail = [{ src: item.imageUrl }];
    pagemap.cse_image = [{ src: item.imageUrl }];
  }

  if (item.rating !== undefined) {
    pagemap.aggregaterating = [
      {
        ratingvalue: String(item.rating),
        ...(item.ratingCount !== undefined ? { ratingcount: String(item.ratingCount) } : {}),
      },
    ];
  }

  if (item.sitelinks && item.sitelinks.length > 0) {
    pagemap.sitelinks = item.sitelinks.map((s) => ({
      title: s.title,
      link: s.link,
    }));
  }

  return pagemap;
}

/**
 * Map a single organic result to a `customsearch#result` item.
 */
function mapOrganicItem(item, query) {
  const link = item.link || '';
  const displayLink = extractDisplayLink(link);
  const formattedUrl = formatUrl(link);
  const title = item.title || '';
  const snippet = item.snippet || '';

  return {
    kind: 'customsearch#result',
    title,
    htmlTitle: highlightTermsHtml(title, query),
    link,
    displayLink,
    snippet,
    htmlSnippet: highlightTermsHtml(snippet, query),
    formattedUrl,
    htmlFormattedUrl: highlightTermsHtml(formattedUrl, query),
    pagemap: buildPagemap(item),
  };
}

/**
 * Map a single image result to a `customsearch#result` image item.
 */
function mapImageItem(img, query) {
  const link = img.imageUrl || img.link || '';
  const contextLink = img.link || link;
  const displayLink = img.domain || extractDisplayLink(contextLink);
  const title = img.title || '';
  const snippet = img.source ? `${title} - ${img.source}` : title;
  const mime = guessImageMime(link);

  return {
    kind: 'customsearch#result',
    title,
    htmlTitle: highlightTermsHtml(title, query),
    link,
    displayLink,
    snippet,
    htmlSnippet: highlightTermsHtml(snippet, query),
    formattedUrl: formatUrl(link),
    htmlFormattedUrl: highlightTermsHtml(formatUrl(link), query),
    mime,
    fileFormat: mime,
    image: {
      contextLink,
      height: img.imageHeight ?? 0,
      width: img.imageWidth ?? 0,
      thumbnailLink: img.thumbnailUrl || link,
      thumbnailHeight: img.thumbnailHeight ?? 0,
      thumbnailWidth: img.thumbnailWidth ?? 0,
    },
    pagemap: {
      cse_image: [{ src: link }],
      ...(img.thumbnailUrl ? { cse_thumbnail: [{ src: img.thumbnailUrl }] } : {}),
    },
  };
}

function guessImageMime(urlStr) {
  const lower = String(urlStr || '').toLowerCase();
  if (lower.includes('.png')) return 'image/png';
  if (lower.includes('.webp')) return 'image/webp';
  if (lower.includes('.gif')) return 'image/gif';
  if (lower.includes('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}

/**
 * Map canonical provider output to exact Google Custom Search JSON API (`customsearch/v1`) schema.
 * @param {ReturnType<import('./providers/serper.js').normalizeSerperResponse>} canonical
 * @param {ReturnType<import('./validation.js').normalizeSearchParams>} params
 */
export function mapToCseResponse(canonical, params) {
  const isImage = params.searchType === 'images';
  const items = isImage
    ? (canonical.images || []).map((img) => mapImageItem(img, params.q))
    : (canonical.organic || []).map((item) => mapOrganicItem(item, params.q));

  const searchTimeSeconds = Math.max(0.01, Number(((canonical.latencyMs || 100) / 1000).toFixed(6)));
  const totalResults = String(canonical.totalResults ?? items.length);
  const count = items.length;
  const startIndex = params.start;

  /** @type {Record<string, any>} */
  const queries = {
    request: [
      buildQueryDescriptor(params, {
        totalResults,
        count,
        startIndex,
      }),
    ],
  };

  if (startIndex > 1) {
    const prevStart = Math.max(1, startIndex - params.num);
    queries.previousPage = [
      buildQueryDescriptor(params, {
        totalResults,
        count: params.num,
        startIndex: prevStart,
      }),
    ];
  }

  const nextStart = startIndex + Math.max(count, params.num);
  if (canonical.hasMore && nextStart <= 100) {
    queries.nextPage = [
      buildQueryDescriptor(params, {
        totalResults,
        count: Math.min(params.num, 101 - nextStart),
        startIndex: nextStart,
      }),
    ];
  }

  /** @type {Record<string, any>} */
  const response = {
    kind: 'customsearch#search',
    url: {
      type: 'application/json',
      template: CSE_URL_TEMPLATE,
    },
    queries,
    context: {
      title: params.cx || 'Google Custom Search',
    },
    searchInformation: {
      searchTime: searchTimeSeconds,
      formattedSearchTime: searchTimeSeconds.toFixed(2),
      totalResults,
      formattedTotalResults: formatTotalResults(totalResults),
    },
  };

  if (canonical.correctedQuery) {
    response.spelling = {
      correctedQuery: canonical.correctedQuery,
      htmlCorrectedQuery: `<b><i>${escapeHtml(canonical.correctedQuery)}</i></b>`,
    };
  }

  response.items = items;

  return response;
}
