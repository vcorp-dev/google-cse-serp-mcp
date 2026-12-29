import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeSearch } from '../core/search-service.js';
import { normalizeSearchParams } from '../core/validation.js';
import { PaymentRequiredError, SearchError } from '../core/errors.js';

export const SERVER_NAME = 'google-cse-serp-mcp';
export const SERVER_VERSION = '1.0.0';
export const PPE_EVENT_NAME = 'serp-page';

/**
 * Create and configure the MCP Server with `google_custom_search` and `google_serp_search` tools.
 *
 * Note: `structuredContent` is intentionally omitted because `outputSchema` is not declared,
 * ensuring compatibility with strict MCP schema validators.
 *
 * @param {object} [options]
 * @param {string} [options.serperApiKey]
 * @param {string} [options.dataforseoLogin]
 * @param {string} [options.dataforseoPassword]
 * @param {boolean} [options.allowExplicitDataForSeo]
 * @param {boolean} [options.byok]
 * @param {() => Promise<void> | void} [options.onBeforeSearch]
 * @param {(count: number, eventName: string, ctx: { byok: boolean }) => Promise<{ eventChargeLimitReached?: boolean } | void>} [options.onCharge]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxRetries]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(ms: number) => Promise<void>} [options.sleepImpl]
 * @param {import('../core/providers/index.js').ProviderRouter} [options.router]
 */
export function createMcpServer(options = {}) {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  const byok = Boolean(options.byok);

  async function runToolSearch(args, mode) {
    try {
      const normalized = normalizeSearchParams({ ...args, mode });

      if (typeof options.onBeforeSearch === 'function') {
        await options.onBeforeSearch({ byok, params: normalized });
      }

      const result = await executeSearch({ ...args, mode }, options);

      if (typeof options.onCharge === 'function') {
        const chargeRes = await options.onCharge(result.meta.creditsUsed, PPE_EVENT_NAME, { byok });
        if (
          !byok &&
          chargeRes?.eventChargeLimitReached &&
          chargeRes.chargedCount !== undefined &&
          chargeRes.chargedCount < result.meta.creditsUsed
        ) {
          throw new PaymentRequiredError(
            'Apify Actor charge limit reached. Increase maxTotalChargeUsd or provide X-Serper-Api-Key (BYOK).',
          );
        }
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result.data, null, 2),
          },
        ],
      };
    } catch (err) {
      return formatToolError(err);
    }
  }

  // Tool 1: Drop-in Google Custom Search JSON API (customsearch/v1)
  server.registerTool(
    'google_custom_search',
    {
      title: 'Google Custom Search (Drop-In customsearch/v1)',
      description:
        'Drop-in replacement for the Google Custom Search JSON API (googleapis.com/customsearch/v1, shutting down Jan 1, 2027). Returns the customsearch/v1 JSON schema (kind, url, queries, searchInformation, items).',
      inputSchema: {
        q: z.string().min(1).max(2048).describe('Search query string (required).'),
        cx: z.string().optional().describe('Optional Custom Search Engine ID (echoed in response metadata).'),
        start: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe('1-based index of the first result to return (start + num - 1 <= 100). Default: 1.'),
        num: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe('Number of search results to return (1..10, matching Google CSE). Default: 10.'),
        gl: z.string().length(2).optional().describe('2-letter ISO country code (e.g., "us", "gb", "de").'),
        hl: z.string().optional().describe('Interface language code (e.g., "en", "es", "pt-br").'),
        lr: z.string().optional().describe('Language restrict (e.g., "lang_en").'),
        cr: z.string().optional().describe('Country restrict (e.g., "countryUS").'),
        siteSearch: z.string().optional().describe('Restrict results to (or exclude) a specific site/domain.'),
        siteSearchFilter: z
          .enum(['i', 'e'])
          .optional()
          .describe('"i" to include siteSearch (default) or "e" to exclude it.'),
        dateRestrict: z
          .string()
          .optional()
          .describe('Restrict results by age: d[N] (days), w[N] (weeks), m[N] (months), y[N] (years).'),
        exactTerms: z.string().optional().describe('Phrase that all results must contain.'),
        excludeTerms: z.string().optional().describe('Space-separated words that must not appear in results.'),
        orTerms: z.string().optional().describe('Additional terms where at least one must appear.'),
        fileType: z.string().optional().describe('Restrict to a specific file extension (e.g., "pdf", "csv").'),
        safe: z.enum(['active', 'off']).optional().describe('SafeSearch level ("active" or "off").'),
        searchType: z
          .enum(['search', 'image', 'images'])
          .optional()
          .describe('Use "image" for Google Image Search, or omit / "search" for web search.'),
        provider: z
          .enum(['auto', 'serper', 'dataforseo'])
          .optional()
          .describe('Upstream provider ("auto" uses Serper with emergency DataForSEO failover; explicit "dataforseo" requires BYOK).'),
      },
    },
    (args) => runToolSearch(args, 'cse'),
  );

  // Tool 2: Rich Google SERP Search
  server.registerTool(
    'google_serp_search',
    {
      title: 'Google SERP Search (Structured)',
      description:
        'Execute a structured Google Search SERP query returning organic results, Knowledge Graph, Answer Box, People Also Ask, Related Searches, Top Stories, News, Images, or Shopping.',
      inputSchema: {
        query: z.string().min(1).max(2048).describe('Search query string (required).'),
        searchType: z
          .enum(['search', 'news', 'images', 'shopping'])
          .optional()
          .describe('Google vertical: "search" (default), "news", "images", or "shopping".'),
        gl: z.string().length(2).optional().describe('2-letter ISO country code (e.g., "us", "gb").'),
        hl: z.string().optional().describe('Language code (e.g., "en", "fr").'),
        location: z.string().optional().describe('Geographic location string (e.g., "Austin, Texas, United States").'),
        page: z.number().int().min(1).max(20).optional().describe('1-based result page number. Default: 1.'),
        num: z.number().int().min(1).max(100).optional().describe('Number of results to request (1..100). Default: 10.'),
        tbs: z.string().optional().describe('Google time/filter parameter (e.g., "qdr:d", "qdr:w", "qdr:m", "qdr:y").'),
        siteSearch: z.string().optional().describe('Optional domain restriction (e.g., "github.com").'),
        dateRestrict: z.string().optional().describe('Alternative to tbs: d[N], w[N], m[N], y[N].'),
        autocorrect: z.boolean().optional().describe('Enable Google query autocorrect. Default: true.'),
        provider: z
          .enum(['auto', 'serper', 'dataforseo'])
          .optional()
          .describe('Upstream provider ("auto", "serper", or BYOK "dataforseo").'),
      },
    },
    (args) => runToolSearch(args, 'serp'),
  );

  return server;
}

function formatToolError(err) {
  const payload =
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

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}
