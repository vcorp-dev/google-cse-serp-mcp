import { ValidationError } from './errors.js';

export const VALID_MODES = Object.freeze(['cse', 'serp']);
export const VALID_SEARCH_TYPES = Object.freeze(['search', 'news', 'images', 'shopping']);
export const VALID_PROVIDERS = Object.freeze(['auto', 'serper', 'dataforseo']);
export const VALID_SAFE_MODES = Object.freeze(['active', 'off']);
export const VALID_SITE_SEARCH_FILTERS = Object.freeze(['i', 'e']);

const DATE_RESTRICT_REGEX = /^([dwmy])(\d{1,3})$/i;
const COUNTRY_CODE_REGEX = /^[a-z]{2}$/i;
const LANG_CODE_REGEX = /^[a-z]{2}(-[a-z0-9]{2,4})?$/i;

/**
 * Normalize CSE dateRestrict (e.g., "d7", "w2", "m3", "y1") to Google tbs param ("qdr:d7").
 * @param {string | undefined} dateRestrict
 * @returns {string | undefined}
 */
export function dateRestrictToTbs(dateRestrict) {
  if (!dateRestrict) return undefined;
  const trimmed = String(dateRestrict).trim();
  if (!trimmed) return undefined;
  const match = DATE_RESTRICT_REGEX.exec(trimmed);
  if (!match) {
    throw new ValidationError(
      `Invalid dateRestrict "${dateRestrict}". Expected format: d[N], w[N], m[N], or y[N] (e.g., "d7", "m1", "y1").`,
      { field: 'dateRestrict', value: dateRestrict },
    );
  }
  const unit = match[1].toLowerCase();
  const count = Number.parseInt(match[2], 10);
  if (count < 1) {
    throw new ValidationError('dateRestrict count must be >= 1.', {
      field: 'dateRestrict',
      value: dateRestrict,
    });
  }
  return count === 1 ? `qdr:${unit}` : `qdr:${unit}${count}`;
}

/**
 * Normalize and validate a single search request (supports both CSE and SERP parameters).
 * @param {Record<string, any>} raw
 */
export function normalizeSearchParams(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError('Search parameters must be a JSON object.');
  }

  const mode = raw.mode ? String(raw.mode).trim().toLowerCase() : 'cse';
  if (!VALID_MODES.includes(mode)) {
    throw new ValidationError(`Invalid mode "${mode}". Must be one of: ${VALID_MODES.join(', ')}.`, {
      field: 'mode',
      value: raw.mode,
    });
  }

  // Accept either `q` (CSE standard) or `query` (SERP standard)
  const rawQuery = raw.q ?? raw.query;
  if (typeof rawQuery !== 'string' || !rawQuery.trim()) {
    throw new ValidationError('Search query (`q` or `query`) is required and must be a non-empty string.', {
      field: 'q',
    });
  }
  const q = rawQuery.trim();
  if (q.length > 2048) {
    throw new ValidationError('Search query exceeds maximum length of 2048 characters.', {
      field: 'q',
      length: q.length,
    });
  }

  // CSE uses searchType="image" for image search; SERP uses "search"|"news"|"images"|"shopping"
  let searchType = raw.searchType ? String(raw.searchType).trim().toLowerCase() : 'search';
  if (searchType === 'image') searchType = 'images';
  if (searchType === 'web' || searchType === 'organic') searchType = 'search';
  if (!VALID_SEARCH_TYPES.includes(searchType)) {
    throw new ValidationError(
      `Invalid searchType "${raw.searchType}". Must be one of: ${VALID_SEARCH_TYPES.join(', ')} (or "image").`,
      { field: 'searchType', value: raw.searchType },
    );
  }

  const provider = raw.provider ? String(raw.provider).trim().toLowerCase() : 'auto';
  if (!VALID_PROVIDERS.includes(provider)) {
    throw new ValidationError(
      `Invalid provider "${raw.provider}". Must be one of: ${VALID_PROVIDERS.join(', ')}.`,
      { field: 'provider', value: raw.provider },
    );
  }

  // Pagination:
  // CSE: start (1-based index, start + num - 1 <= 100), num (1..10)
  // SERP: page (1-based page, 1..20), num (1..100)
  const num = raw.num !== undefined && raw.num !== '' && raw.num !== null ? Number(raw.num) : 10;
  if (!Number.isInteger(num) || num < 1) {
    throw new ValidationError('`num` must be a positive integer.', { field: 'num', value: raw.num });
  }
  const maxNum = mode === 'cse' ? 10 : 100;
  if (num > maxNum) {
    throw new ValidationError(`\`num\` must be between 1 and ${maxNum} for mode="${mode}".`, {
      field: 'num',
      value: raw.num,
      max: maxNum,
    });
  }

  const hasStart = raw.start !== undefined && raw.start !== '' && raw.start !== null;
  const hasPage = raw.page !== undefined && raw.page !== '' && raw.page !== null;

  let start = 1;
  let page = 1;

  // In SERP mode, honor explicit `page` when `start` is absent or left at default 1
  if (hasPage && (!hasStart || (mode === 'serp' && Number(raw.start) === 1))) {
    page = Number(raw.page);
    if (!Number.isInteger(page) || page < 1 || page > 20) {
      throw new ValidationError('`page` must be an integer between 1 and 20.', {
        field: 'page',
        value: raw.page,
      });
    }
    start = (page - 1) * num + 1;
  } else if (hasStart) {
    start = Number(raw.start);
    if (!Number.isInteger(start) || start < 1 || start > 100) {
      throw new ValidationError('`start` must be an integer between 1 and 100.', {
        field: 'start',
        value: raw.start,
      });
    }
    if (mode === 'cse' && start + num - 1 > 100) {
      throw new ValidationError(
        `Invalid Value: Google CSE caps results at index 100 (start=${start}, num=${num} exceeds 100).`,
        {
          field: 'start',
          start,
          num,
        },
      );
    }
    page = Math.floor((start - 1) / 10) + 1;
  }

  let gl;
  if (raw.gl !== undefined && raw.gl !== null && String(raw.gl).trim() !== '') {
    gl = String(raw.gl).trim().toLowerCase();
    if (!COUNTRY_CODE_REGEX.test(gl)) {
      throw new ValidationError(
        `Invalid country code gl="${raw.gl}". Expected 2-letter ISO code (e.g., "us", "gb").`,
        {
          field: 'gl',
          value: raw.gl,
        },
      );
    }
  }

  let hl;
  if (raw.hl !== undefined && raw.hl !== null && String(raw.hl).trim() !== '') {
    hl = String(raw.hl).trim().toLowerCase();
    if (!LANG_CODE_REGEX.test(hl)) {
      throw new ValidationError(
        `Invalid language code hl="${raw.hl}". Expected ISO code (e.g., "en", "pt-br").`,
        {
          field: 'hl',
          value: raw.hl,
        },
      );
    }
  }

  let lr;
  if (raw.lr !== undefined && raw.lr !== null && String(raw.lr).trim() !== '') {
    lr = String(raw.lr).trim();
    if (!hl) {
      const m = /^lang_([a-z]{2}(?:-[a-z]{2})?)$/i.exec(lr);
      if (m) hl = m[1].toLowerCase();
    }
  }

  let cr;
  if (raw.cr !== undefined && raw.cr !== null && String(raw.cr).trim() !== '') {
    cr = String(raw.cr).trim();
    if (!gl) {
      const m = /^country([A-Z]{2})$/i.exec(cr);
      if (m) gl = m[1].toLowerCase();
    }
  }

  let safe = 'off';
  if (raw.safe !== undefined && raw.safe !== null && String(raw.safe).trim() !== '') {
    safe = String(raw.safe).trim().toLowerCase();
    if (safe === 'high' || safe === 'medium') safe = 'active';
    if (!VALID_SAFE_MODES.includes(safe)) {
      throw new ValidationError(`Invalid safe="${raw.safe}". Must be "active" or "off".`, {
        field: 'safe',
        value: raw.safe,
      });
    }
  }

  const siteSearch = raw.siteSearch ? String(raw.siteSearch).trim() : undefined;
  const siteSearchFilter = raw.siteSearchFilter
    ? String(raw.siteSearchFilter).trim().toLowerCase()
    : 'i';
  if (!VALID_SITE_SEARCH_FILTERS.includes(siteSearchFilter)) {
    throw new ValidationError(
      `Invalid siteSearchFilter="${raw.siteSearchFilter}". Must be "i" (include) or "e" (exclude).`,
      {
        field: 'siteSearchFilter',
        value: raw.siteSearchFilter,
      },
    );
  }

  const dateRestrict = raw.dateRestrict ? String(raw.dateRestrict).trim() : undefined;
  const tbsFromDateRestrict = dateRestrictToTbs(dateRestrict);
  const tbs = raw.tbs ? String(raw.tbs).trim() : tbsFromDateRestrict;

  const exactTerms = raw.exactTerms ? String(raw.exactTerms).trim() : undefined;
  const excludeTerms = raw.excludeTerms ? String(raw.excludeTerms).trim() : undefined;
  const orTerms = raw.orTerms ? String(raw.orTerms).trim() : undefined;
  const fileType = raw.fileType ? String(raw.fileType).trim().replace(/^\./, '') : undefined;
  const cx = raw.cx ? String(raw.cx).trim() : undefined;
  const location = raw.location ? String(raw.location).trim() : undefined;
  const autocorrect = raw.autocorrect !== undefined ? Boolean(raw.autocorrect) : true;

  return {
    mode,
    q,
    searchType,
    provider,
    start,
    page,
    num,
    gl,
    hl,
    lr,
    cr,
    safe,
    siteSearch,
    siteSearchFilter,
    dateRestrict,
    tbs,
    exactTerms,
    excludeTerms,
    orTerms,
    fileType,
    cx,
    location,
    autocorrect,
  };
}

/**
 * Compose the effective Google query string by folding CSE query modifiers
 * (`siteSearch`, `exactTerms`, `excludeTerms`, `orTerms`, `fileType`) into `q`.
 * @param {ReturnType<typeof normalizeSearchParams>} params
 * @returns {string}
 */
export function buildEffectiveQuery(params) {
  const parts = [params.q];

  if (params.exactTerms) {
    parts.push(`"${params.exactTerms.replace(/"/g, '')}"`);
  }

  if (params.orTerms) {
    const terms = params.orTerms
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (terms.length > 1) {
      parts.push(`(${terms.join(' OR ')})`);
    } else if (terms.length === 1) {
      parts.push(terms[0]);
    }
  }

  if (params.excludeTerms) {
    const excluded = params.excludeTerms
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => (t.startsWith('-') ? t : `-${t}`));
    parts.push(...excluded);
  }

  if (params.siteSearch) {
    const cleanSite = params.siteSearch.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const prefix = params.siteSearchFilter === 'e' ? '-site:' : 'site:';
    parts.push(`${prefix}${cleanSite}`);
  }

  if (params.fileType) {
    parts.push(`filetype:${params.fileType}`);
  }

  return parts.join(' ').trim();
}
