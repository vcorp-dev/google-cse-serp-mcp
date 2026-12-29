import { Actor, log } from 'apify';
import { runActor } from './runner.js';
import { createHttpServer } from '../mcp/http.js';

await Actor.init();

try {
  // Support Apify Standby Mode (live Streamable HTTP MCP + /customsearch/v1 drop-in endpoint)
  if (process.env.APIFY_META_ORIGIN === 'STANDBY') {
    const port = Number(process.env.ACTOR_STANDBY_PORT || process.env.PORT || 4321);
    const server = createHttpServer({
      isStandby: true,
      env: process.env,
      timeoutMs: process.env.SEARCH_TIMEOUT_MS ? Number(process.env.SEARCH_TIMEOUT_MS) : 10_000,
      maxRetries: process.env.SEARCH_MAX_RETRIES ? Number(process.env.SEARCH_MAX_RETRIES) : 3,
      onCharge: async (count, eventName, { byok }) => {
        if (byok) return { eventChargeLimitReached: false };
        return Actor.charge({ eventName, count });
      },
    });

    await new Promise((resolve) => server.listen(port, '0.0.0.0', resolve));
    log.info(`Standby HTTP/MCP server listening on port ${port} (/mcp, /customsearch/v1, /serp, /health)`);
  } else {
    const input = (await Actor.getInput()) || {};
    await runActor({
      input,
      actorApi: {
        pushData: (data) => Actor.pushData(data),
        setValue: (key, value) => Actor.setValue(key, value),
        charge: (opts) => Actor.charge(opts),
      },
      log: (msg) => log.info(msg),
    });
    await Actor.exit();
  }
} catch (err) {
  log.error(`Actor failed: ${err?.message || err}`);
  await Actor.fail(err?.message || 'Actor execution failed');
}
