import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSearchParams } from '../src/core/validation.js';
import { normalizeSerperResponse } from '../src/core/providers/serper.js';
import { mapToCseResponse, highlightTermsHtml, escapeHtml } from '../src/core/cse-mapper.js';
import { MOCK_SERPER_WEB, MOCK_SERPER_IMAGES } from './fixtures/mock-serper.js';

test('escapeHtml and highlightTermsHtml safely escape XSS and highlight query words', () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  const highlighted = highlightTermsHtml('Custom Search <Docs> for Google API', 'google search');
  assert.equal(highlighted, 'Custom <b>Search</b> &lt;Docs&gt; for <b>Google</b> API');
});

test('mapToCseResponse produces exact Google customsearch/v1 schema parity', () => {
  const params = normalizeSearchParams({
    mode: 'cse',
    q: 'google custom search api alternative',
    cx: '0123456789:abcdef',
    start: 1,
    num: 5,
    gl: 'us',
    hl: 'en',
  });

  const canonical = normalizeSerperResponse(MOCK_SERPER_WEB, {
    params,
    effectiveQuery: params.q,
    offsetInPage: 0,
    attempts: 1,
    latencyMs: 250,
  });

  const cse = mapToCseResponse(canonical, params);

  // Top-level CSE fields
  assert.equal(cse.kind, 'customsearch#search');
  assert.equal(cse.url.type, 'application/json');
  assert.match(cse.url.template, /^https:\/\/www\.googleapis\.com\/customsearch\/v1\?/);
  assert.equal(cse.context.title, '0123456789:abcdef');

  // searchInformation
  assert.equal(typeof cse.searchInformation.searchTime, 'number');
  assert.equal(cse.searchInformation.formattedSearchTime, '0.25');
  assert.equal(typeof cse.searchInformation.totalResults, 'string');
  assert.equal(typeof cse.searchInformation.formattedTotalResults, 'string');

  // queries.request & pagination
  assert.equal(cse.queries.request.length, 1);
  assert.equal(cse.queries.request[0].searchTerms, 'google custom search api alternative');
  assert.equal(cse.queries.request[0].startIndex, 1);
  assert.equal(cse.queries.request[0].count, 5);
  assert.equal(cse.queries.request[0].cx, '0123456789:abcdef');
  assert.equal(cse.queries.request[0].gl, 'us');
  assert.equal(cse.queries.request[0].hl, 'en');
  assert.equal(cse.queries.previousPage, undefined);
  assert.equal(cse.queries.nextPage[0].startIndex, 6);

  // items schema parity
  assert.equal(cse.items.length, 5);
  const first = cse.items[0];
  assert.equal(first.kind, 'customsearch#result');
  assert.equal(first.title, 'Custom Search JSON API | Programmable Search Engine <Docs>');
  assert.match(first.htmlTitle, /&lt;Docs&gt;/);
  assert.match(first.htmlTitle, /<b>Search<\/b>/);
  assert.equal(first.link, 'https://developers.google.com/custom-search/v1/overview');
  assert.equal(first.displayLink, 'developers.google.com');
  assert.equal(first.formattedUrl, 'https://developers.google.com/custom-search/v1/overview');
  assert.ok(first.htmlFormattedUrl);
  assert.ok(first.snippet);
  assert.ok(first.htmlSnippet.includes('<b>Google</b>'));
  assert.ok(Array.isArray(first.pagemap.metatags));
  assert.equal(first.pagemap.sitelinks.length, 2);

  // Second item has rating and imageUrl -> pagemap.aggregaterating & cse_thumbnail
  const second = cse.items[1];
  assert.equal(second.pagemap.aggregaterating[0].ratingvalue, '4.9');
  assert.equal(second.pagemap.aggregaterating[0].ratingcount, '128');
  assert.equal(second.pagemap.cse_thumbnail[0].src, 'https://example.com/images/cse-guide.png');
});

test('mapToCseResponse includes previousPage when start > 1 and stops nextPage past 100', () => {
  const params = normalizeSearchParams({
    mode: 'cse',
    q: 'google search',
    start: 91,
    num: 10,
  });

  const canonical = normalizeSerperResponse(MOCK_SERPER_WEB, {
    params,
    effectiveQuery: params.q,
    offsetInPage: 0,
    attempts: 1,
    latencyMs: 120,
  });

  const cse = mapToCseResponse(canonical, params);
  assert.equal(cse.queries.previousPage[0].startIndex, 81);
  assert.equal(cse.queries.nextPage, undefined);
});

test('mapToCseResponse maps Google Image Search (searchType="image") properly', () => {
  const params = normalizeSearchParams({
    mode: 'cse',
    q: 'sunset mountains',
    searchType: 'image',
    num: 5,
  });

  const canonical = normalizeSerperResponse(MOCK_SERPER_IMAGES, {
    params,
    effectiveQuery: params.q,
    offsetInPage: 0,
    attempts: 1,
    latencyMs: 150,
  });

  const cse = mapToCseResponse(canonical, params);
  assert.equal(cse.queries.request[0].searchType, 'image');
  assert.equal(cse.items.length, 1);
  assert.equal(cse.items[0].mime, 'image/png');
  assert.equal(cse.items[0].fileFormat, 'image/png');
  assert.equal(cse.items[0].image.width, 1920);
  assert.equal(cse.items[0].image.height, 1080);
  assert.equal(cse.items[0].image.contextLink, 'https://images.example.com/gallery/alpine-sunset');
});

test('hasMore accounts for offsetInPage and omits nextPage when results are exhausted', () => {
  const params = normalizeSearchParams({
    mode: 'cse',
    q: 'google search',
    start: 5,
    num: 5,
  });

  // MOCK_SERPER_WEB has 6 organic results; offsetInPage=4 yields only 2 results -> exhausted!
  const canonical = normalizeSerperResponse(MOCK_SERPER_WEB, {
    params,
    effectiveQuery: params.q,
    offsetInPage: 4,
    requestNum: 10,
    attempts: 1,
    latencyMs: 120,
  });

  assert.equal(canonical.organic.length, 2);
  assert.equal(canonical.hasMore, false);

  const cse = mapToCseResponse(canonical, params);
  assert.equal(cse.items.length, 2);
  assert.equal(cse.queries.nextPage, undefined);
  assert.equal(cse.queries.previousPage[0].startIndex, 1);
});
