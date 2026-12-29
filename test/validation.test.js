import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSearchParams,
  buildEffectiveQuery,
  dateRestrictToTbs,
} from '../src/core/validation.js';
import { ValidationError } from '../src/core/errors.js';

test('dateRestrictToTbs converts CSE dateRestrict formats accurately', () => {
  assert.equal(dateRestrictToTbs('d1'), 'qdr:d');
  assert.equal(dateRestrictToTbs('d7'), 'qdr:d7');
  assert.equal(dateRestrictToTbs('w2'), 'qdr:w2');
  assert.equal(dateRestrictToTbs('m3'), 'qdr:m3');
  assert.equal(dateRestrictToTbs('y1'), 'qdr:y');
  assert.equal(dateRestrictToTbs(undefined), undefined);

  assert.throws(() => dateRestrictToTbs('x5'), ValidationError);
  assert.throws(() => dateRestrictToTbs('d0'), ValidationError);
});

test('normalizeSearchParams accepts CSE parameters and derives defaults', () => {
  const params = normalizeSearchParams({
    q: 'nodejs mcp server',
    cx: 'abc123',
    start: 11,
    num: 10,
    gl: 'US',
    hl: 'en',
    siteSearch: 'https://github.com/',
    siteSearchFilter: 'i',
    dateRestrict: 'm6',
    exactTerms: 'streamable http',
    excludeTerms: 'deprecated legacy',
    fileType: '.pdf',
    safe: 'active',
  });

  assert.equal(params.mode, 'cse');
  assert.equal(params.q, 'nodejs mcp server');
  assert.equal(params.cx, 'abc123');
  assert.equal(params.start, 11);
  assert.equal(params.page, 2);
  assert.equal(params.num, 10);
  assert.equal(params.gl, 'us');
  assert.equal(params.hl, 'en');
  assert.equal(params.tbs, 'qdr:m6');
  assert.equal(params.fileType, 'pdf');
  assert.equal(params.safe, 'active');

  const effective = buildEffectiveQuery(params);
  assert.equal(
    effective,
    'nodejs mcp server "streamable http" -deprecated -legacy site:github.com filetype:pdf',
  );
});

test('buildEffectiveQuery supports siteSearchFilter="e" and orTerms', () => {
  const params = normalizeSearchParams({
    q: 'search api',
    siteSearch: 'pinterest.com',
    siteSearchFilter: 'e',
    orTerms: 'serper dataforseo',
  });
  const effective = buildEffectiveQuery(params);
  assert.equal(effective, 'search api (serper OR dataforseo) -site:pinterest.com');
});

test('normalizeSearchParams derives gl/hl from cr/lr when omitted', () => {
  const params = normalizeSearchParams({
    q: 'test',
    cr: 'countryDE',
    lr: 'lang_de',
  });
  assert.equal(params.gl, 'de');
  assert.equal(params.hl, 'de');
});

test('normalizeSearchParams honors page=2 in SERP mode even when start is omitted or 1', () => {
  const p1 = normalizeSearchParams({ mode: 'serp', query: 'seo', page: 2, num: 10 });
  assert.equal(p1.page, 2);
  assert.equal(p1.start, 11);

  const p2 = normalizeSearchParams({ mode: 'serp', query: 'seo', page: 3, start: 1, num: 20 });
  assert.equal(p2.page, 3);
  assert.equal(p2.start, 41);
});

test('normalizeSearchParams rejects invalid inputs and ANY start+num-1 > 100 in CSE mode', () => {
  assert.throws(() => normalizeSearchParams({}), ValidationError);
  assert.throws(() => normalizeSearchParams({ q: '   ' }), ValidationError);
  assert.throws(() => normalizeSearchParams({ q: 'ok', mode: 'invalid' }), ValidationError);
  assert.throws(() => normalizeSearchParams({ q: 'ok', mode: 'cse', num: 11 }), ValidationError);
  assert.throws(() => normalizeSearchParams({ q: 'ok', mode: 'cse', start: 95, num: 10 }), ValidationError);
  assert.throws(() => normalizeSearchParams({ q: 'ok', mode: 'cse', start: 98, num: 5 }), ValidationError);
  assert.throws(() => normalizeSearchParams({ q: 'ok', gl: 'USA' }), ValidationError);
  assert.throws(() => normalizeSearchParams({ q: 'ok', safe: 'invalid' }), ValidationError);
  assert.throws(() => normalizeSearchParams({ q: 'ok', siteSearchFilter: 'x' }), ValidationError);
});
