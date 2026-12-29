import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runActor, PPE_EVENT_NAME, FREE_TIER_DEMO_CAP } from '../src/actor/runner.js';
import { executeSearch } from '../src/core/search-service.js';
import { MOCK_SERPER_WEB, mockJsonResponse } from './fixtures/mock-serper.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const noSleep = async () => {};

function createMockActorApi(options = {}) {
  const pushed = [];
  const kv = new Map();
  const charges = [];
  return {
    pushed,
    kv,
    charges,
    api: {
      async pushData(item) {
        pushed.push(item);
      },
      async setValue(key, val) {
        kv.set(key, val);
      },
      async charge(opts) {
        charges.push(opts);
        const total = charges.reduce((sum, c) => sum + (c.count || 1), 0);
        if (options.limitAfter && total >= options.limitAfter) {
          return { eventChargeLimitReached: true };
        }
        return { eventChargeLimitReached: false };
      },
    },
  };
}

test('Apify Actor executes batch CSE queries, charges PPE serp-page, and writes RUN_SUMMARY', async () => {
  const mockFetch = async () => mockJsonResponse(MOCK_SERPER_WEB, 200);
  const mockActor = createMockActorApi();

  const summary = await runActor({
    input: {
      mode: 'cse',
      queries: ['query one', 'query two', 'query three'],
      num: 3,
      gl: 'us',
      maxConcurrency: 2,
    },
    actorApi: mockActor.api,
    log: () => {},
    env: {
      APIFY_IS_AT_HOME: '1',
      APIFY_USER_IS_PAYING: 'true',
      SERPER_API_KEY: 'platform-secret-key',
    },
    executeSearchFn: (params, opts) =>
      executeSearch(params, { ...opts, fetchImpl: mockFetch, sleepImpl: noSleep }),
  });

  assert.equal(summary.succeededQueries, 3);
  assert.equal(summary.failedQueries, 0);
  assert.equal(summary.chargedEvents, 3);
  assert.equal(summary.byokChargeWaived, false);
  assert.equal(mockActor.pushed.length, 3);
  assert.equal(mockActor.charges[0].eventName, PPE_EVENT_NAME);
  assert.deepEqual(mockActor.kv.get('RUN_SUMMARY'), summary);
});

test('Apify Actor charges 2 serp-page events when num=20 (prevents negative-margin exploit)', async () => {
  const mockFetch = async () => mockJsonResponse({ ...MOCK_SERPER_WEB, credits: 2 }, 200);
  const mockActor = createMockActorApi();

  const summary = await runActor({
    input: {
      mode: 'serp',
      queries: ['high volume query'],
      num: 20,
    },
    actorApi: mockActor.api,
    log: () => {},
    env: {
      APIFY_IS_AT_HOME: '1',
      APIFY_USER_IS_PAYING: 'true',
      SERPER_API_KEY: 'platform-secret-key',
    },
    executeSearchFn: (params, opts) =>
      executeSearch(params, { ...opts, fetchImpl: mockFetch, sleepImpl: noSleep }),
  });

  assert.equal(summary.chargedEvents, 2);
  assert.equal(mockActor.charges.length, 1);
  assert.deepEqual(mockActor.charges[0], { eventName: PPE_EVENT_NAME, count: 2 });
});

test('Apify Actor enforces free-tier demo cap when user is non-paying and not BYOK', async () => {
  const mockFetch = async () => mockJsonResponse(MOCK_SERPER_WEB, 200);
  const mockActor = createMockActorApi();
  const tenQueries = Array.from({ length: 10 }, (_, i) => `query ${i + 1}`);

  const summary = await runActor({
    input: {
      mode: 'serp',
      queries: tenQueries,
      maxConcurrency: 2,
    },
    actorApi: mockActor.api,
    log: () => {},
    env: {
      APIFY_IS_AT_HOME: '1',
      APIFY_USER_IS_PAYING: 'false',
      SERPER_API_KEY: 'platform-secret-key',
    },
    executeSearchFn: (params, opts) =>
      executeSearch(params, { ...opts, fetchImpl: mockFetch, sleepImpl: noSleep }),
  });

  assert.equal(summary.freeTierCapped, true);
  assert.equal(summary.processedQueries, FREE_TIER_DEMO_CAP);
  assert.equal(mockActor.pushed.length, FREE_TIER_DEMO_CAP);
});

test('Apify Actor waives serp-page charge and removes free cap when user supplies BYOK serperApiKey', async () => {
  const mockFetch = async () => mockJsonResponse(MOCK_SERPER_WEB, 200);
  const mockActor = createMockActorApi();
  const sevenQueries = Array.from({ length: 7 }, (_, i) => `byok query ${i + 1}`);

  const summary = await runActor({
    input: {
      mode: 'cse',
      queries: sevenQueries,
      serperApiKey: 'user-own-serper-key',
      maxConcurrency: 3,
    },
    actorApi: mockActor.api,
    log: () => {},
    env: {
      APIFY_IS_AT_HOME: '1',
      APIFY_USER_IS_PAYING: 'false',
    },
    executeSearchFn: (params, opts) =>
      executeSearch(params, { ...opts, fetchImpl: mockFetch, sleepImpl: noSleep }),
  });

  assert.equal(summary.freeTierCapped, false);
  assert.equal(summary.byokUsed, true);
  assert.equal(summary.byokChargeWaived, true);
  assert.equal(summary.chargedEvents, 0);
  assert.equal(mockActor.charges.length, 0);
  assert.equal(summary.succeededQueries, 7);
});

test('Apify Actor stops cleanly when eventChargeLimitReached is returned by Actor.charge()', async () => {
  const mockFetch = async () => mockJsonResponse(MOCK_SERPER_WEB, 200);
  const mockActor = createMockActorApi({ limitAfter: 2 });

  const summary = await runActor({
    input: {
      mode: 'cse',
      queries: ['q1', 'q2', 'q3', 'q4', 'q5'],
      maxConcurrency: 1,
    },
    actorApi: mockActor.api,
    log: () => {},
    env: {
      APIFY_IS_AT_HOME: '1',
      APIFY_USER_IS_PAYING: 'true',
      SERPER_API_KEY: 'platform-key',
    },
    executeSearchFn: (params, opts) =>
      executeSearch(params, { ...opts, fetchImpl: mockFetch, sleepImpl: noSleep }),
  });

  assert.equal(summary.chargeLimitReached, true);
  assert.equal(summary.chargedEvents, 2);
  assert.equal(summary.succeededQueries, 2);
});

test('Apify Actor strict BYOK isolation prevents partial-BYOK host key drain', async () => {
  const visitedUrls = [];
  const mockFetch = async (url) => {
    visitedUrls.push(url);
    return mockJsonResponse({ message: 'Unauthorized' }, 401);
  };

  // 1. Fake DataForSEO BYOK MUST NOT touch host env.SERPER_API_KEY
  const actor1 = createMockActorApi();
  const sum1 = await runActor({
    input: {
      mode: 'cse',
      queries: ['drain attempt'],
      dataforseoLogin: 'fake-dfs',
      dataforseoPassword: 'fake-password',
    },
    actorApi: actor1.api,
    log: () => {},
    env: {
      APIFY_IS_AT_HOME: '1',
      APIFY_USER_IS_PAYING: 'false',
      SERPER_API_KEY: 'host-serper-secret',
      DATAFORSEO_LOGIN: 'host-dfs',
      DATAFORSEO_PASSWORD: 'host-dfs-password',
    },
    executeSearchFn: (params, opts) =>
      executeSearch(params, { ...opts, fetchImpl: mockFetch, sleepImpl: noSleep }),
  });
  assert.equal(sum1.failedQueries, 1);
  assert.equal(visitedUrls.some((u) => u.includes('google.serper.dev')), false);
  assert.equal(visitedUrls.some((u) => u.includes('api.dataforseo.com')), true);

  visitedUrls.length = 0;

  // 2. Fake Serper BYOK MUST NOT fail over to host env.DATAFORSEO_*
  const actor2 = createMockActorApi();
  const sum2 = await runActor({
    input: {
      mode: 'cse',
      queries: ['failover drain attempt'],
      serperApiKey: 'fake-serper',
    },
    actorApi: actor2.api,
    log: () => {},
    env: {
      APIFY_IS_AT_HOME: '1',
      APIFY_USER_IS_PAYING: 'false',
      SERPER_API_KEY: 'host-serper-secret',
      DATAFORSEO_LOGIN: 'host-dfs',
      DATAFORSEO_PASSWORD: 'host-dfs-password',
    },
    executeSearchFn: (params, opts) =>
      executeSearch(params, { ...opts, fetchImpl: mockFetch, sleepImpl: noSleep }),
  });
  assert.equal(sum2.failedQueries, 1);
  assert.equal(visitedUrls.some((u) => u.includes('google.serper.dev')), true);
  assert.equal(visitedUrls.some((u) => u.includes('api.dataforseo.com')), false);
});

test('Registry & Apify manifests conform to MCP v0.1, grant-mckinsey Standby URL, and UX schema constraints', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const serverJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8'));
  const actorJson = JSON.parse(fs.readFileSync(path.join(ROOT, '.actor/actor.json'), 'utf8'));
  const inputSchema = JSON.parse(fs.readFileSync(path.join(ROOT, '.actor/input_schema.json'), 'utf8'));

  // MCP Registry v0.1 checks
  assert.equal(pkg.mcpName, 'io.github.vcorp-dev/google-cse-serp-mcp');
  assert.equal(serverJson.name, pkg.mcpName);
  assert.ok(serverJson.description.length <= 100, `server.json description too long: ${serverJson.description.length}`);
  const serperEnv = serverJson.packages[0].environmentVariables.find((e) => e.name === 'SERPER_API_KEY');
  assert.equal(serperEnv.isRequired, false);
  assert.equal(
    serverJson.remotes[0].url,
    'https://grant-mckinsey--google-cse-serp-mcp.apify.actor/mcp',
  );
  const remoteHeaderNames = serverJson.remotes[0].headers.map((h) => h.name);
  assert.deepEqual(remoteHeaderNames, ['Authorization', 'X-Serper-Api-Key']);
  assert.equal(serverJson.remotes[0].headers[0].isRequired, true);
  assert.equal(serverJson.remotes[0].headers[1].isRequired, false);

  // actor.json memory bounds and 1:1 dataset views (cse & serp)
  assert.equal(actorJson.minMemoryMbytes, 256);
  assert.equal(actorJson.maxMemoryMbytes, 1024);
  for (const viewName of ['cse', 'serp']) {
    const view = actorJson.storages.dataset.views[viewName];
    assert.ok(view, `Missing dataset view: ${viewName}`);
    assert.deepEqual(
      Object.keys(view.display.properties),
      view.transformation.fields,
      `1:1 mismatch between transformation.fields and display.properties in view "${viewName}"`,
    );
  }

  // input_schema.json UX checks: no `q` double-billing field, no `start` default, no backticks in titles, no duplicate `image`
  assert.equal(inputSchema.properties.q, undefined);
  assert.equal(inputSchema.properties.start.default, undefined);
  assert.deepEqual(inputSchema.properties.searchType.enum, ['search', 'news', 'images', 'shopping']);
  for (const [key, prop] of Object.entries(inputSchema.properties)) {
    assert.ok(!prop.title.includes('`'), `Backtick found in title of "${key}": ${prop.title}`);
    if (prop.enum) {
      assert.ok(Array.isArray(prop.enumTitles), `Missing enumTitles on "${key}"`);
      assert.equal(prop.enumTitles.length, prop.enum.length);
    }
  }
});
