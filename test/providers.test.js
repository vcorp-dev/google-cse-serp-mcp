import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSearch } from '../src/core/search-service.js';
import {
  ProviderAuthError,
  ProviderUnavailableError,
  RateLimitError,
  TimeoutError,
  ValidationError,
} from '../src/core/errors.js';
import {
  MOCK_SERPER_WEB,
  MOCK_DATAFORSEO_WEB,
  mockJsonResponse,
} from './fixtures/mock-serper.js';

const noSleep = async () => {};

test('Serper provider sends exact query modifiers, gl/hl, tbs, and slices start/num offsets', async () => {
  let capturedUrl = '';
  let capturedBody = null;
  let capturedHeaders = null;

  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    return mockJsonResponse(MOCK_SERPER_WEB, 200);
  };

  const result = await executeSearch(
    {
      mode: 'cse',
      q: 'custom search',
      siteSearch: 'developers.google.com',
      dateRestrict: 'd7',
      gl: 'gb',
      hl: 'en',
      start: 2,
      num: 3,
    },
    {
      serperApiKey: 'test-serper-key',
      fetchImpl: mockFetch,
      sleepImpl: noSleep,
    },
  );

  assert.equal(capturedUrl, 'https://google.serper.dev/search');
  assert.equal(capturedHeaders['X-API-KEY'], 'test-serper-key');
  assert.equal(capturedBody.q, 'custom search site:developers.google.com');
  assert.equal(capturedBody.gl, 'gb');
  assert.equal(capturedBody.hl, 'en');
  assert.equal(capturedBody.tbs, 'qdr:d7');
  assert.equal(capturedBody.page, 1);

  // start=2, num=3 slices MOCK_SERPER_WEB.organic[1..4) -> 3 items starting at index 1
  assert.equal(result.data.items.length, 3);
  assert.equal(result.data.items[0].link, 'https://example.com/blog/google-cse-alternatives?ref=nav');
  assert.equal(result.meta.provider, 'serper');
  assert.equal(result.meta.fallbackUsed, false);
});

test('Retry logic recovers from HTTP 429 and HTTP 503 with exponential backoff', async () => {
  let calls = 0;
  const delays = [];

  const mockFetch = async () => {
    calls += 1;
    if (calls === 1) return mockJsonResponse({ message: 'rate limited' }, 429, { 'retry-after': '0' });
    if (calls === 2) return mockJsonResponse({ message: 'upstream error' }, 503);
    return mockJsonResponse(MOCK_SERPER_WEB, 200);
  };

  const result = await executeSearch(
    { mode: 'serp', query: 'retry resilience test', num: 3 },
    {
      serperApiKey: 'test-key',
      maxRetries: 3,
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    },
  );

  assert.equal(calls, 3);
  assert.equal(delays.length, 2);
  assert.equal(result.meta.attempts, 3);
  assert.equal(result.data.mode, 'serp');
  assert.equal(result.data.organic.length, 3);
  assert.equal(result.data.knowledgeGraph.title, 'Google Programmable Search Engine');
  assert.equal(result.data.peopleAlsoAsk.length, 1);
  assert.equal(result.data.relatedSearches.length, 2);
});

test('Strict timeout triggers TimeoutError after exhausting retries', async () => {
  let calls = 0;
  const mockFetch = async (_url, init) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };

  await assert.rejects(
    () =>
      executeSearch(
        { mode: 'cse', q: 'timeout test' },
        {
          serperApiKey: 'test-key',
          timeoutMs: 25,
          maxRetries: 1,
          fetchImpl: mockFetch,
          sleepImpl: noSleep,
        },
      ),
    (err) => {
      assert.ok(err instanceof TimeoutError);
      assert.equal(err.statusCode, 504);
      assert.equal(err.code, 'UPSTREAM_TIMEOUT');
      return true;
    },
  );
  assert.equal(calls, 2);
});

test('HTTP 401 fails fast without retrying', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return mockJsonResponse({ message: 'Unauthorized' }, 401);
  };

  await assert.rejects(
    () =>
      executeSearch(
        { mode: 'cse', q: 'auth test', provider: 'serper' },
        {
          serperApiKey: 'bad-key',
          maxRetries: 3,
          fetchImpl: mockFetch,
          sleepImpl: noSleep,
        },
      ),
    (err) => {
      assert.ok(err instanceof ProviderAuthError);
      assert.equal(err.statusCode, 401);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test('Automatic multi-provider fallback routes from Serper failure to DataForSEO', async () => {
  const visitedUrls = [];

  const mockFetch = async (url) => {
    visitedUrls.push(url);
    if (url.includes('google.serper.dev')) {
      return mockJsonResponse({ message: 'quota exceeded' }, 429);
    }
    if (url.includes('api.dataforseo.com')) {
      return mockJsonResponse(MOCK_DATAFORSEO_WEB, 200);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await executeSearch(
    { mode: 'cse', q: 'google custom search api alternative', provider: 'auto' },
    {
      serperApiKey: 'serper-key',
      dataforseoLogin: 'dfs-user',
      dataforseoPassword: 'dfs-password',
      maxRetries: 0,
      fetchImpl: mockFetch,
      sleepImpl: noSleep,
    },
  );

  assert.equal(visitedUrls.length, 2);
  assert.match(visitedUrls[0], /google\.serper\.dev/);
  assert.match(visitedUrls[1], /api\.dataforseo\.com/);
  assert.equal(result.meta.provider, 'dataforseo');
  assert.equal(result.meta.fallbackUsed, true);
  assert.equal(result.data.kind, 'customsearch#search');
  assert.equal(result.data.items.length, 1);
  assert.equal(result.data.items[0].title, 'Fallback Result from DataForSEO');
  assert.equal(result.data.searchInformation.totalResults, '420000');
});

test('Non-retryable HTTP 400 fails fast on attempt 1 without tight-looping', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return mockJsonResponse({ message: 'Bad Request' }, 400);
  };

  await assert.rejects(
    () =>
      executeSearch(
        { mode: 'cse', q: 'bad request test', provider: 'serper' },
        {
          serperApiKey: 'test-key',
          maxRetries: 3,
          fetchImpl: mockFetch,
          sleepImpl: noSleep,
        },
      ),
    (err) => {
      assert.ok(err instanceof ProviderUnavailableError);
      assert.equal(err.statusCode, 400);
      assert.equal(err.retryable, false);
      const env = err.toJSON();
      assert.equal(env.error.code, 400);
      assert.equal(env.error.status, 'INVALID_ARGUMENT');
      assert.equal(env.error.errors[0].domain, 'global');
      return true;
    },
  );
  assert.equal(calls, 1);
});

test('Non-BYOK user cannot force provider="dataforseo", while BYOK user can', async () => {
  const mockFetch = async () => mockJsonResponse(MOCK_DATAFORSEO_WEB, 200);

  await assert.rejects(
    () =>
      executeSearch(
        { mode: 'cse', q: 'force dfs', provider: 'dataforseo' },
        {
          dataforseoLogin: 'platform-dfs',
          dataforseoPassword: 'platform-secret',
          allowExplicitDataForSeo: false,
          fetchImpl: mockFetch,
          sleepImpl: noSleep,
        },
      ),
    (err) => {
      assert.ok(err instanceof ValidationError);
      assert.equal(err.statusCode, 400);
      return true;
    },
  );

  const okRes = await executeSearch(
    { mode: 'cse', q: 'byok dfs', provider: 'dataforseo' },
    {
      dataforseoLogin: 'byok-dfs',
      dataforseoPassword: 'byok-secret',
      allowExplicitDataForSeo: true,
      fetchImpl: mockFetch,
      sleepImpl: noSleep,
    },
  );
  assert.equal(okRes.meta.provider, 'dataforseo');
});

test('Serper num > 10 reports creditsUsed >= 2 to prevent negative-margin PPE', async () => {
  const mockFetch = async () => mockJsonResponse({ ...MOCK_SERPER_WEB, credits: 2 }, 200);

  const result = await executeSearch(
    { mode: 'serp', query: 'large page', num: 20 },
    {
      serperApiKey: 'test-key',
      fetchImpl: mockFetch,
      sleepImpl: noSleep,
    },
  );
  assert.equal(result.meta.creditsUsed, 2);
});

test('Exhausted 429 without fallback throws structured RateLimitError with Google envelope', async () => {
  const mockFetch = async () => mockJsonResponse({ message: 'Too Many Requests' }, 429);

  await assert.rejects(
    () =>
      executeSearch(
        { mode: 'cse', q: 'rate limit test', provider: 'serper' },
        {
          serperApiKey: 'serper-key',
          maxRetries: 1,
          fetchImpl: mockFetch,
          sleepImpl: noSleep,
        },
      ),
    (err) => {
      assert.ok(err instanceof RateLimitError);
      assert.equal(err.statusCode, 429);
      const env = err.toJSON();
      assert.equal(env.error.status, 'RESOURCE_EXHAUSTED');
      assert.equal(env.error.errors[0].reason, 'rateLimitExceeded');
      return true;
    },
  );
});
