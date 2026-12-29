#!/usr/bin/env node
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer, PPE_EVENT_NAME, SERVER_NAME, SERVER_VERSION } from './server.js';
import { executeSearch } from '../core/search-service.js';
import { normalizeSearchParams } from '../core/validation.js';
import {
  PayloadTooLargeError,
  PaymentRequiredError,
  ProviderAuthError,
  SearchError,
  ValidationError,
} from '../core/errors.js';

export const STANDBY_FREE_TIER_CAP = 5;

const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, X-Api-Key, X-Serper-Api-Key, X-DataForSEO-Login, X-DataForSEO-Password, Mcp-Session-Id',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
});

/**
 * Constant-time string equality check for API key authentication.
 */
function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Parse request URL safely, resisting malformed Host headers.
 * @param {http.IncomingMessage} req
 * @returns {URL}
 */
function parseRequestUrl(req) {
  const rawPath = req.url || '/';
  try {
    const rawHost =
      typeof req.headers.host === 'string' && req.headers.host.trim()
        ? req.headers.host.trim()
        : 'localhost';
    return new URL(rawPath, `http://${rawHost}`);
  } catch {
    return new URL(rawPath, 'http://localhost');
  }
}

/**
 * Extract bearer token from Authorization header (never used as a Serper API key).
 * @param {http.IncomingMessage} req
 * @returns {string | undefined}
 */
function extractBearerToken(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    return token || undefined;
  }
  return undefined;
}

/**
 * Resolve per-request credentials and enforce Standby / Standalone security policies.
 *
 * Security rules:
 * 1. `Authorization: Bearer <token>` is NEVER assigned to `serperApiKey`.
 *    BYOK Serper keys MUST be passed via `X-Serper-Api-Key`.
 * 2. Strict BYOK isolation: when any BYOK header is provided, host env keys are NEVER
 *    used as fallback (prevents partial-BYOK host key drain).
 * 3. In standalone HTTP mode (`!isStandby`), host `SERPER_API_KEY` is NEVER exposed
 *    unauthenticated: callers must either supply BYOK headers or present `SERVER_API_KEY`.
 * 4. In Apify Standby mode (`isStandby`), once `eventChargeLimitReached` is observed,
 *    `state.chargeLimitReached` is latched so subsequent non-BYOK requests short-circuit
 *    with HTTP 402 before calling upstream providers.
 */
function resolveRequestContext(req, baseOptions, state) {
  const env = baseOptions.env || process.env;
  const isStandby = baseOptions.isStandby ?? env.APIFY_META_ORIGIN === 'STANDBY';
  const isPaying = env.APIFY_USER_IS_PAYING === 'true';

  const byokSerperKey =
    typeof req.headers['x-serper-api-key'] === 'string' && req.headers['x-serper-api-key'].trim()
      ? req.headers['x-serper-api-key'].trim()
      : undefined;

  const byokDfsLogin =
    typeof req.headers['x-dataforseo-login'] === 'string' && req.headers['x-dataforseo-login'].trim()
      ? req.headers['x-dataforseo-login'].trim()
      : undefined;

  const byokDfsPassword =
    typeof req.headers['x-dataforseo-password'] === 'string' &&
    req.headers['x-dataforseo-password'].trim()
      ? req.headers['x-dataforseo-password'].trim()
      : undefined;

  const hasByokDfs = Boolean(byokDfsLogin && byokDfsPassword);
  const hasByok = Boolean(byokSerperKey || hasByokDfs);

  const serverApiKey = baseOptions.serverApiKey ?? env.SERVER_API_KEY;
  const bearerToken = extractBearerToken(req);
  const xApiKey =
    typeof req.headers['x-api-key'] === 'string' && req.headers['x-api-key'].trim()
      ? req.headers['x-api-key'].trim()
      : undefined;
  const presentedKey = bearerToken || xApiKey;

  const onBeforeSearch = ({ params } = {}) => {
    // Standalone HTTP security guard: never expose host SERPER_API_KEY unauthenticated
    if (!isStandby && !hasByok) {
      const isAuthorized =
        Boolean(serverApiKey && presentedKey) && timingSafeEqualStr(presentedKey, serverApiKey);
      if (!isAuthorized) {
        throw new ProviderAuthError(
          'Authentication required. Provide X-Serper-Api-Key (BYOK) or a valid Authorization: Bearer <SERVER_API_KEY> token.',
          'http-auth',
          401,
        );
      }
    }

    // Standby charge-limit latch: short-circuit before upstream call once limit is reached
    if (isStandby && !hasByok && state.chargeLimitReached) {
      throw new PaymentRequiredError(
        'Apify Actor charge limit reached. Increase maxTotalChargeUsd or provide X-Serper-Api-Key (BYOK).',
      );
    }

    // Apify Standby free-tier protection (runs after parameter validation)
    if (isStandby && !isPaying && !hasByok) {
      const requestedNum = params?.num ?? 10;
      if (requestedNum > 10) {
        throw new PaymentRequiredError(
          'Free-tier Standby requests are limited to num <= 10. Upgrade to a paid Apify plan or pass X-Serper-Api-Key (BYOK).',
          { maxNum: 10 },
        );
      }
      if (state.freeTierQueriesUsed >= STANDBY_FREE_TIER_CAP) {
        throw new PaymentRequiredError(
          `Free-tier Standby demo limit (${STANDBY_FREE_TIER_CAP} queries) reached. Upgrade to a paid Apify plan or pass X-Serper-Api-Key (BYOK).`,
          { limit: STANDBY_FREE_TIER_CAP },
        );
      }
      state.freeTierQueriesUsed += 1;
    }
  };

  const onCharge = async (creditsUsed, eventName, ctx) => {
    if (typeof baseOptions.onCharge !== 'function') return undefined;
    const chargeRes = await baseOptions.onCharge(creditsUsed, eventName, ctx);
    if (!ctx?.byok && chargeRes?.eventChargeLimitReached) {
      state.chargeLimitReached = true;
    }
    return chargeRes;
  };

  // Strict BYOK credential isolation: never fall back to host env when BYOK is supplied
  const resolvedSerperKey = hasByok
    ? byokSerperKey || ''
    : baseOptions.serperApiKey !== undefined
      ? baseOptions.serperApiKey
      : env.SERPER_API_KEY || '';

  const resolvedDfsLogin = hasByok
    ? byokDfsLogin || ''
    : baseOptions.dataforseoLogin !== undefined
      ? baseOptions.dataforseoLogin
      : env.DATAFORSEO_LOGIN || '';

  const resolvedDfsPassword = hasByok
    ? byokDfsPassword || ''
    : baseOptions.dataforseoPassword !== undefined
      ? baseOptions.dataforseoPassword
      : env.DATAFORSEO_PASSWORD || '';

  return {
    isStandby,
    isPaying,
    hasByok,
    onBeforeSearch,
    onCharge,
    searchOptions: {
      ...baseOptions,
      byok: hasByok,
      allowExplicitDataForSeo: hasByokDfs,
      serperApiKey: resolvedSerperKey,
      dataforseoLogin: resolvedDfsLogin,
      dataforseoPassword: resolvedDfsPassword,
      onBeforeSearch,
      onCharge,
    },
  };
}

/**
 * Read and parse JSON request body safely with a 1 MB size limit.
 * Throws PayloadTooLargeError (413) or ValidationError (400) on invalid JSON.
 * @param {http.IncomingMessage} req
 */
async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  const maxBytes = 1024 * 1024;

  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError('Request body exceeds 1 MB limit.');
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return undefined;

  try {
    return JSON.parse(raw);
  } catch {
    throw new ValidationError('Invalid JSON in request body.');
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    ...CORS_HEADERS,
  });
  res.end(body);
}

/**
 * Create a Node.js HTTP server exposing:
 *  - `POST /mcp` (Stateless Streamable HTTP MCP Server)
 *  - `GET /customsearch/v1` (Drop-in Google Custom Search JSON API HTTP endpoint)
 *  - `GET /serp` (Structured Google SERP HTTP endpoint)
 *  - `GET /health` (Readiness & health check)
 *
 * @param {object} [baseOptions]
 * @param {boolean} [baseOptions.isStandby]
 * @param {string} [baseOptions.serverApiKey]
 * @param {(count: number, eventName: string, ctx: { byok: boolean }) => Promise<{ eventChargeLimitReached?: boolean, chargedCount?: number } | void>} [baseOptions.onCharge]
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [baseOptions.env]
 */
export function createHttpServer(baseOptions = {}) {
  const state = { freeTierQueriesUsed: 0, chargeLimitReached: false };

  async function handleRestSearch(req, res, url, mode) {
    const ctx = resolveRequestContext(req, baseOptions, state);
    const rawParams = Object.fromEntries(url.searchParams.entries());

    // Validate parameters BEFORE incrementing free-tier quota or hitting upstream
    const normalized = normalizeSearchParams({ ...rawParams, mode });
    ctx.onBeforeSearch({ params: normalized });

    const result = await executeSearch({ ...rawParams, mode }, ctx.searchOptions);

    const chargeRes = await ctx.onCharge(result.meta.creditsUsed, PPE_EVENT_NAME, {
      byok: ctx.hasByok,
    });
    // Fair delivery: only withhold response with 402 if the current request was NOT fully charged
    if (
      !ctx.hasByok &&
      chargeRes?.eventChargeLimitReached &&
      chargeRes.chargedCount !== undefined &&
      chargeRes.chargedCount < result.meta.creditsUsed
    ) {
      throw new PaymentRequiredError(
        'Apify Actor charge limit reached. Increase maxTotalChargeUsd or provide X-Serper-Api-Key (BYOK).',
      );
    }

    sendJson(res, 200, result.data);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = parseRequestUrl(req);

      // CORS preflight
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
        sendJson(res, 200, {
          status: 'ok',
          service: SERVER_NAME,
          version: SERVER_VERSION,
          endpoints: {
            mcp: '/mcp',
            cse: '/customsearch/v1',
            serp: '/serp',
            health: '/health',
          },
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/customsearch/v1') {
        await handleRestSearch(req, res, url, 'cse');
        return;
      }

      if (req.method === 'GET' && url.pathname === '/serp') {
        await handleRestSearch(req, res, url, 'serp');
        return;
      }

      // Streamable HTTP MCP endpoint: /mcp
      if (url.pathname === '/mcp') {
        for (const [k, v] of Object.entries(CORS_HEADERS)) {
          res.setHeader(k, v);
        }

        if (req.method === 'POST') {
          const parsedBody = await readJsonBody(req);
          const ctx = resolveRequestContext(req, baseOptions, state);
          const mcpServer = createMcpServer(ctx.searchOptions);
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
          });

          res.on('close', () => {
            transport.close().catch(() => {});
            mcpServer.close().catch(() => {});
          });

          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, parsedBody);
          return;
        }

        sendJson(res, 405, {
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Method not allowed. Use POST /mcp for stateless Streamable HTTP MCP requests.',
          },
          id: null,
        });
        return;
      }

      sendJson(res, 404, {
        error: {
          code: 404,
          message: `Route ${req.method} ${url.pathname} not found.`,
          errors: [
            {
              message: `Route ${req.method} ${url.pathname} not found.`,
              domain: 'global',
              reason: 'notFound',
            },
          ],
          status: 'NOT_FOUND',
        },
      });
    } catch (err) {
      if (err instanceof SearchError) {
        sendJson(res, err.statusCode, err.toJSON());
        return;
      }
      sendJson(res, 500, {
        error: {
          code: 500,
          message: err?.message || 'Unexpected server error.',
          errors: [
            {
              message: err?.message || 'Unexpected server error.',
              domain: 'global',
              reason: 'internalError',
            },
          ],
          status: 'INTERNAL',
        },
      });
    }
  });
}

// Run standalone if executed directly
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const port = Number(process.env.PORT || process.env.ACTOR_STANDBY_PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const server = createHttpServer({
    timeoutMs: process.env.SEARCH_TIMEOUT_MS ? Number(process.env.SEARCH_TIMEOUT_MS) : 10_000,
    maxRetries: process.env.SEARCH_MAX_RETRIES ? Number(process.env.SEARCH_MAX_RETRIES) : 3,
  });

  server.listen(port, host, () => {
    process.stdout.write(
      `[${SERVER_NAME}] Streamable HTTP MCP & CSE API listening on http://${host}:${port} (/mcp, /customsearch/v1, /serp, /health)\n`,
    );
  });
}
