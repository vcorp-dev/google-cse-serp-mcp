#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './server.js';

async function main() {
  const server = createMcpServer({
    serperApiKey: process.env.SERPER_API_KEY,
    dataforseoLogin: process.env.DATAFORSEO_LOGIN,
    dataforseoPassword: process.env.DATAFORSEO_PASSWORD,
    allowExplicitDataForSeo: Boolean(process.env.DATAFORSEO_LOGIN && process.env.DATAFORSEO_PASSWORD),
    timeoutMs: process.env.SEARCH_TIMEOUT_MS ? Number(process.env.SEARCH_TIMEOUT_MS) : 10_000,
    maxRetries: process.env.SEARCH_MAX_RETRIES ? Number(process.env.SEARCH_MAX_RETRIES) : 3,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[google-cse-serp-mcp] Fatal error: ${err?.stack || err}\n`);
  process.exit(1);
});
