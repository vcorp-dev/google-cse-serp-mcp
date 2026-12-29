import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSearch } from '../src/core/search-service.js';

const hasKey = Boolean(process.env.SERPER_API_KEY && process.env.SERPER_API_KEY.trim());

test(
  'Live smoke test (1 query): real Serper API maps to valid Google customsearch/v1 schema',
  { skip: !hasKey },
  async () => {
    const result = await executeSearch({
      mode: 'cse',
      q: 'Model Context Protocol',
      num: 3,
      gl: 'us',
      hl: 'en',
      cx: 'live-smoke-test',
    });

    assert.equal(result.meta.provider, 'serper');
    assert.equal(result.data.kind, 'customsearch#search');
    assert.equal(result.data.queries.request[0].searchTerms, 'Model Context Protocol');
    assert.equal(result.data.queries.request[0].cx, 'live-smoke-test');
    assert.ok(Array.isArray(result.data.items));
    assert.ok(result.data.items.length >= 1 && result.data.items.length <= 3);

    const first = result.data.items[0];
    assert.equal(first.kind, 'customsearch#result');
    assert.ok(first.title.length > 0);
    assert.ok(first.htmlTitle.length > 0);
    assert.match(first.link, /^https?:\/\//);
    assert.ok(first.displayLink.length > 0);
    assert.ok(first.pagemap && Array.isArray(first.pagemap.metatags));
  },
);
