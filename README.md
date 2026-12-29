# Google Custom Search (`customsearch/v1`) Replacement, SERP Actor & MCP Server

Google Custom Search JSON API (`googleapis.com/customsearch/v1`) shuts down on **January 1, 2027**. This package provides a compatible `/customsearch/v1` response mapper, a structured Google SERP mode, an Apify Pay-Per-Event (PPE) Actor with Standby HTTP support, and a Model Context Protocol (MCP) server (`stdio` and Streamable HTTP).

## What It Does

- **`mode: "cse"` (`GET /customsearch/v1` / `google_custom_search`):** Accepts standard Google CSE query parameters (`q`, `cx`, `start`, `num`, `gl`, `hl`, `lr`, `cr`, `siteSearch`, `siteSearchFilter`, `dateRestrict`, `exactTerms`, `excludeTerms`, `orTerms`, `fileType`, `safe`, `searchType=image`) and returns the `customsearch/v1` JSON schema (`kind`, `url`, `queries`, `context`, `searchInformation`, `spelling`, `items`). Errors follow the Google APIs envelope (`{ error: { code, message, errors[], status } }`).
- **`mode: "serp"` (`GET /serp` / `google_serp_search`):** Returns structured organic results, Knowledge Graph, Answer Box, People Also Ask, Related Searches, Top Stories, News, Images, and Shopping.
- **Resilient Upstream Execution:** Uses strict per-attempt timeouts (`AbortController`), exponential backoff with jitter on `429`/`5xx`/timeouts, `Retry-After` handling, fast-fail on non-retryable `4xx`, and automatic `Serper` → `DataForSEO` failover when fallback credentials are configured.

---

## Migrating From Google Custom Search JSON API

Point your existing HTTP client at the Apify Standby endpoint (`https://grant-mckinsey--google-cse-serp-mcp.apify.actor/customsearch/v1`) or your self-hosted instance (`http://localhost:3000/customsearch/v1`).

### JavaScript / TypeScript
```js
const url = new URL('https://grant-mckinsey--google-cse-serp-mcp.apify.actor/customsearch/v1');
url.searchParams.set('q', 'model context protocol');
url.searchParams.set('cx', 'my-legacy-cx');
url.searchParams.set('num', '10');
url.searchParams.set('start', '1');

const res = await fetch(url, {
  headers: {
    // Hosted Apify Standby billing:
    Authorization: `Bearer ${process.env.APIFY_TOKEN}`,
    // Optional BYOK (waives serp-page upstream charges):
    // 'X-Serper-Api-Key': process.env.SERPER_API_KEY,
  },
});
const data = await res.json();

for (const item of data.items) {
  console.log(item.title, item.link, item.displayLink);
}
```

### Python
```python
import os
import requests

resp = requests.get(
    "https://grant-mckinsey--google-cse-serp-mcp.apify.actor/customsearch/v1",
    params={
        "q": "model context protocol",
        "cx": "my-legacy-cx",
        "siteSearch": "github.com",
        "dateRestrict": "m1",
        "gl": "us",
        "hl": "en",
        "start": 1,
        "num": 10,
    },
    headers={"Authorization": f"Bearer {os.environ['APIFY_TOKEN']}"},
    timeout=15,
)
data = resp.json()
for item in data["items"]:
    print(item["title"], "->", item["link"])
```

### cURL
```bash
curl -sG "https://grant-mckinsey--google-cse-serp-mcp.apify.actor/customsearch/v1" \
  -H "Authorization: Bearer $APIFY_TOKEN" \
  --data-urlencode "q=google custom search api alternative" \
  --data-urlencode "num=5" \
  --data-urlencode "gl=us" \
  --data-urlencode "hl=en"
```

### Sample `/customsearch/v1` JSON Response
```json
{
  "kind": "customsearch#search",
  "url": {
    "type": "application/json",
    "template": "https://www.googleapis.com/customsearch/v1?q={searchTerms}&..."
  },
  "queries": {
    "request": [
      {
        "title": "Google Custom Search - model context protocol",
        "totalResults": "1000",
        "searchTerms": "model context protocol",
        "count": 1,
        "startIndex": 1,
        "inputEncoding": "utf8",
        "outputEncoding": "utf8",
        "safe": "off",
        "cx": "my-legacy-cx"
      }
    ],
    "nextPage": [{ "startIndex": 2, "count": 1 }]
  },
  "context": { "title": "my-legacy-cx" },
  "searchInformation": {
    "searchTime": 0.25,
    "formattedSearchTime": "0.25",
    "totalResults": "1000",
    "formattedTotalResults": "1,000"
  },
  "items": [
    {
      "kind": "customsearch#result",
      "title": "Model Context Protocol",
      "htmlTitle": "<b>Model</b> <b>Context</b> <b>Protocol</b>",
      "link": "https://modelcontextprotocol.io/",
      "displayLink": "modelcontextprotocol.io",
      "snippet": "An open protocol that standardizes how applications provide context to LLMs.",
      "htmlSnippet": "An open <b>protocol</b> that standardizes how applications provide <b>context</b> to LLMs.",
      "formattedUrl": "https://modelcontextprotocol.io",
      "htmlFormattedUrl": "https://modelcontextprotocol.io",
      "pagemap": {
        "metatags": [
          {
            "og:title": "Model Context Protocol",
            "og:url": "https://modelcontextprotocol.io/"
          }
        ]
      }
    }
  ]
}
```

### CSE Compatibility & Known Differences

| Feature | Google CSE (`customsearch/v1`) | This Replacement |
|---|---|---|
| `cx` (Engine ID) | Applies saved Programmable Search Engine site rules & refinements | Echoed in `context.title` and `queries.request[0].cx`; pass domain filters explicitly via `siteSearch` / `siteSearchFilter`. |
| `pagemap` | Full page-level microdata/OpenGraph crawled by Google | Populated from SERP metadata (`metatags`, `cse_thumbnail`, `cse_image`, `sitelinks`, `aggregaterating` when available). |
| `num` | `1..10` per request | `1..10` in `cse` mode; `1..100` in `serp` mode (`num > 10` bills `ceil(num / 10)` events). |
| `start` cap | Rejects `start + num - 1 > 100` with HTTP 400 | Identical: rejects `start + num - 1 > 100` with HTTP 400 Google error envelope. |
| `safe` | Server-side SafeSearch filtering | Validated and echoed in `queries.request[0].safe`; upstream SERP filtering depends on provider support. |

---

## MCP Server (`google_custom_search` + `google_serp_search`)

### Exposed Tools
| Tool | Mode | Returns |
|---|---|---|
| `google_custom_search` | `cse` | `customsearch/v1` JSON (`items`, `queries`, `searchInformation`, `pagemap`). |
| `google_serp_search` | `serp` | Structured SERP JSON (`organic`, `knowledgeGraph`, `answerBox`, `peopleAlsoAsk`, `relatedSearches`, `news`, `images`, `shopping`). |

### Stdio (`npx`) — Claude Desktop / Cursor / Windsurf
```json
{
  "mcpServers": {
    "google-cse-serp": {
      "command": "npx",
      "args": ["-y", "@vcorp-dev/google-cse-serp-mcp"],
      "env": {
        "SERPER_API_KEY": "your-serper-api-key"
      }
    }
  }
}
```

### Streamable HTTP (Apify Standby)
```json
{
  "mcpServers": {
    "google-cse-serp": {
      "type": "streamable-http",
      "url": "https://grant-mckinsey--google-cse-serp-mcp.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_APIFY_TOKEN"
      }
    }
  }
}
```
To use your own Serper key on Standby and waive `serp-page` charges, add `"X-Serper-Api-Key": "your-serper-key"` to `headers`.

---

## Apify Pay-Per-Event (PPE) Pricing & BYOK Policy

| Event | Description | Free | Bronze | Silver | Gold |
|---|---|---:|---:|---:|---:|
| `serp-page` | 1 search page (up to 10 results; `num > 10` bills `ceil(num / 10)` events) | $4.00 / 1k | $2.20 / 1k | $1.75 / 1k | $1.50 / 1k |

- **BYOK (`serperApiKey` / `X-Serper-Api-Key` or DataForSEO credentials):** Supplying your own upstream credentials waives `serp-page` charges and removes the free-tier demo cap.
- **Free-tier protection:** Non-paying Apify accounts without BYOK are capped at 5 queries per run (or 5 Standby requests).
- **Provider routing:** `provider: "dataforseo"` requires BYOK DataForSEO credentials. Non-BYOK requests use `provider: "auto"` (Serper primary with emergency DataForSEO failover).

---

## Self-Hosting & Local Development

When running `npm run mcp:http` outside Apify Standby, the server never exposes a host `SERPER_API_KEY` unauthenticated. Callers must pass either:
- `Authorization: Bearer <SERVER_API_KEY>` (matching the `SERVER_API_KEY` env var) to use host credentials, or
- `X-Serper-Api-Key: <key>` (BYOK) per request.

```bash
npm install

# Run automated unit & integration tests (mocked upstream, 0 API credits spent)
npm test

# Optional: run 1-query live smoke test against Serper (requires SERPER_API_KEY)
npm run test:live

# Start standalone Streamable HTTP MCP + /customsearch/v1 server on port 3000
SERVER_API_KEY=local-secret SERPER_API_KEY=your-key npm run mcp:http

# Start stdio MCP server
SERPER_API_KEY=your-key npm run mcp:stdio
```

## License

MIT
