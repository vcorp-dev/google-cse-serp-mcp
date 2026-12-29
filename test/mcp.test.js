import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp/server.js';
import { createHttpServer, STANDBY_FREE_TIER_CAP } from '../src/mcp/http.js';
import { MOCK_SERPER_WEB, mockJsonResponse } from './fixtures/mock-serper.js';

const noSleep = async () => {};

test('MCP Server exposes google_custom_search and google_serp_search without undeclared structuredContent', async () => {
  const mockFetch = async () => mockJsonResponse(MOCK_SERPER_WEB, 200);
  const server = createMcpServer({
    serperApiKey: 'test-serper-key',
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const listed = await client.listTools();
    const toolNames = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, ['google_custom_search', 'google_serp_search']);

    const cseRes = await client.callTool({
      name: 'google_custom_search',
      arguments: {
        q: 'google custom search api alternative',
        cx: 'my-cx-id',
        num: 3,
        gl: 'us',
        hl: 'en',
      },
    });

    assert.equal(cseRes.isError, undefined);
    assert.equal(cseRes.structuredContent, undefined);
    const csePayload = JSON.parse(cseRes.content[0].text);
    assert.equal(csePayload.kind, 'customsearch#search');
    assert.equal(csePayload.items.length, 3);
    assert.equal(csePayload.queries.request[0].cx, 'my-cx-id');

    const serpRes = await client.callTool({
      name: 'google_serp_search',
      arguments: {
        query: 'google custom search api alternative',
        searchType: 'search',
        num: 2,
      },
    });

    assert.equal(serpRes.isError, undefined);
    assert.equal(serpRes.structuredContent, undefined);
    const serpPayload = JSON.parse(serpRes.content[0].text);
    assert.equal(serpPayload.mode, 'serp');
    assert.equal(serpPayload.organic.length, 2);
  } finally {
    await client.close();
    await server.close();
  }
});

test('MCP Server returns Google APIs error envelope when provider auth fails', async () => {
  const mockFetch = async () => mockJsonResponse({ message: 'Invalid API key' }, 401);
  const server = createMcpServer({
    serperApiKey: 'bad-key',
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const res = await client.callTool({
      name: 'google_custom_search',
      arguments: { q: 'test failure' },
    });
    assert.equal(res.isError, true);
    const errObj = JSON.parse(res.content[0].text);
    assert.equal(errObj.error.code, 401);
    assert.equal(errObj.error.status, 'UNAUTHENTICATED');
    assert.equal(errObj.error.errors[0].domain, 'global');
    assert.equal(errObj.error.errors[0].reason, 'authError');
  } finally {
    await client.close();
    await server.close();
  }
});

test('Standalone HTTP server blocks unauthenticated access to host SERPER_API_KEY and validates JSON/size', async () => {
  const seenKeys = [];
  const mockFetch = async (_url, init) => {
    seenKeys.push(init.headers['X-API-KEY']);
    return mockJsonResponse(MOCK_SERPER_WEB, 200);
  };

  const httpServer = createHttpServer({
    isStandby: false,
    serverApiKey: 'my-server-secret',
    serperApiKey: 'host-serper-secret',
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  try {
    // 1. Unauthenticated request is rejected with 401 (host key never touched)
    const unauthRes = await fetch(`${baseUrl}/customsearch/v1?q=test`);
    assert.equal(unauthRes.status, 401);
    const unauthJson = await unauthRes.json();
    assert.equal(unauthJson.error.status, 'UNAUTHENTICATED');
    assert.equal(seenKeys.length, 0);

    // 2. Authorized with SERVER_API_KEY uses host SERPER_API_KEY
    const authRes = await fetch(`${baseUrl}/customsearch/v1?q=test&num=2`, {
      headers: { Authorization: 'Bearer my-server-secret' },
    });
    assert.equal(authRes.status, 200);
    assert.equal(seenKeys[0], 'host-serper-secret');

    // 3. BYOK X-Serper-Api-Key works without SERVER_API_KEY
    const byokRes = await fetch(`${baseUrl}/customsearch/v1?q=test&num=2`, {
      headers: { 'X-Serper-Api-Key': 'user-byok-key' },
    });
    assert.equal(byokRes.status, 200);
    assert.equal(seenKeys[1], 'user-byok-key');

    // 4. Invalid JSON to /mcp returns 400
    const badJsonRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJsonRes.status, 400);

    // 5. Oversized (>1MB) body to /mcp returns 413
    const hugeBody = JSON.stringify({ pad: 'a'.repeat(1024 * 1024 + 50) });
    const hugeRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeBody,
    });
    assert.equal(hugeRes.status, 413);

    // 6. CORS preflight exposes X-DataForSEO-* headers
    const optRes = await fetch(`${baseUrl}/customsearch/v1`, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);
    const allowHeaders = optRes.headers.get('access-control-allow-headers') || '';
    assert.match(allowHeaders, /X-DataForSEO-Login/);
    assert.match(allowHeaders, /X-DataForSEO-Password/);
  } finally {
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test('Standby HTTP & MCP server never overwrites SERPER_API_KEY with apify_api_ Bearer token, calls onCharge, and returns 402 on limit', async () => {
  const seenKeys = [];
  const charges = [];
  let hitLimit = false;

  const mockFetch = async (_url, init) => {
    seenKeys.push(init.headers['X-API-KEY']);
    return mockJsonResponse(MOCK_SERPER_WEB, 200);
  };

  const httpServer = createHttpServer({
    isStandby: true,
    env: {
      APIFY_META_ORIGIN: 'STANDBY',
      APIFY_USER_IS_PAYING: 'true',
      SERPER_API_KEY: 'platform-serper-key',
    },
    onCharge: async (count, eventName, ctx) => {
      charges.push({ count, eventName, byok: ctx.byok });
      return { eventChargeLimitReached: hitLimit };
    },
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  try {
    // 1. Bearer apify_api_... MUST NOT overwrite host SERPER_API_KEY
    const res1 = await fetch(`${baseUrl}/customsearch/v1?q=standby+test&num=2`, {
      headers: { Authorization: 'Bearer apify_api_TESTTOKEN123' },
    });
    assert.equal(res1.status, 200);
    assert.equal(seenKeys[0], 'platform-serper-key');
    assert.equal(charges.length, 1);
    assert.deepEqual(charges[0], { count: 1, eventName: 'serp-page', byok: false });

    // 2. MCP tool call over POST /mcp also triggers onCharge
    const mcpCall = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer apify_api_TESTTOKEN123',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'google_custom_search',
          arguments: { q: 'mcp standby charge', num: 2 },
        },
      }),
    });
    assert.equal(mcpCall.status, 200);
    assert.equal(seenKeys[1], 'platform-serper-key');
    assert.equal(charges.length, 2);

    // 3. Fair delivery + latch: when chargeRes reports eventChargeLimitReached with full chargedCount,
    //    current request returns 200 (never withhold paid data) AND next request short-circuits with 402 before upstream fetch.
    hitLimit = true;
    const paidRes = await fetch(`${baseUrl}/customsearch/v1?q=last+paid`, {
      headers: { Authorization: 'Bearer apify_api_TESTTOKEN123' },
    });
    assert.equal(paidRes.status, 200);
    assert.equal(seenKeys.length, 3);

    const latchedRes = await fetch(`${baseUrl}/customsearch/v1?q=after+latch`, {
      headers: { Authorization: 'Bearer apify_api_TESTTOKEN123' },
    });
    assert.equal(latchedRes.status, 402);
    assert.equal(seenKeys.length, 3); // Upstream fetch was NOT called after latch!
    const limitJson = await latchedRes.json();
    assert.equal(limitJson.error.code, 402);
    assert.equal(limitJson.error.status, 'RESOURCE_EXHAUSTED');
    assert.equal(limitJson.error.errors[0].reason, 'chargeLimitExceeded');
  } finally {
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test('Standby HTTP strict BYOK isolation prevents partial-BYOK host key drain', async () => {
  const visitedUrls = [];
  const mockFetch = async (url) => {
    visitedUrls.push(url);
    if (url.includes('google.serper.dev')) {
      return mockJsonResponse({ message: 'Invalid Serper key' }, 401);
    }
    if (url.includes('api.dataforseo.com')) {
      return mockJsonResponse({ message: 'Invalid DataForSEO creds' }, 401);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const httpServer = createHttpServer({
    isStandby: true,
    env: {
      APIFY_META_ORIGIN: 'STANDBY',
      APIFY_USER_IS_PAYING: 'true',
      SERPER_API_KEY: 'host-serper-secret',
      DATAFORSEO_LOGIN: 'host-dfs-login',
      DATAFORSEO_PASSWORD: 'host-dfs-password',
    },
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  try {
    // 1. Fake DataForSEO BYOK MUST NOT touch host SERPER_API_KEY
    const dfsRes = await fetch(`${baseUrl}/customsearch/v1?q=bypass+attempt`, {
      headers: {
        'X-DataForSEO-Login': 'fake-login',
        'X-DataForSEO-Password': 'fake-password',
      },
    });
    assert.equal(dfsRes.status, 401);
    assert.equal(visitedUrls.some((u) => u.includes('google.serper.dev')), false);
    assert.equal(visitedUrls.some((u) => u.includes('api.dataforseo.com')), true);

    visitedUrls.length = 0;

    // 2. Fake Serper BYOK MUST NOT fail over to host DataForSEO credentials
    const serperRes = await fetch(`${baseUrl}/customsearch/v1?q=failover+attempt`, {
      headers: { 'X-Serper-Api-Key': 'fake-serper-key' },
    });
    assert.equal(serperRes.status, 401);
    assert.equal(visitedUrls.some((u) => u.includes('google.serper.dev')), true);
    assert.equal(visitedUrls.some((u) => u.includes('api.dataforseo.com')), false);
  } finally {
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test('Standby enforces free-tier cap after validation and rejects free num > 10', async () => {
  const mockFetch = async () => mockJsonResponse(MOCK_SERPER_WEB, 200);

  const httpServer = createHttpServer({
    isStandby: true,
    env: {
      APIFY_META_ORIGIN: 'STANDBY',
      APIFY_USER_IS_PAYING: 'false',
      SERPER_API_KEY: 'platform-serper-key',
    },
    fetchImpl: mockFetch,
    sleepImpl: noSleep,
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  try {
    // Invalid request (missing q) must return 400 and NOT consume free-tier quota
    const badReq = await fetch(`${baseUrl}/customsearch/v1`);
    assert.equal(badReq.status, 400);

    // Free-tier num > 10 on /serp is rejected with 402
    const bigReq = await fetch(`${baseUrl}/serp?q=big&num=20`);
    assert.equal(bigReq.status, 402);

    // All 5 valid free-tier queries still succeed
    for (let i = 0; i < STANDBY_FREE_TIER_CAP; i++) {
      const r = await fetch(`${baseUrl}/customsearch/v1?q=free+${i}`);
      assert.equal(r.status, 200);
    }
    const blocked = await fetch(`${baseUrl}/customsearch/v1?q=free+over`);
    assert.equal(blocked.status, 402);

    // Passing BYOK X-Serper-Api-Key still works after free cap
    const byokOk = await fetch(`${baseUrl}/customsearch/v1?q=byok+ok`, {
      headers: { 'X-Serper-Api-Key': 'user-byok-key' },
    });
    assert.equal(byokOk.status, 200);
  } finally {
    await new Promise((resolve) => httpServer.close(resolve));
  }
});
