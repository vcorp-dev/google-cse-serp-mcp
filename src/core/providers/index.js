import { SerperProvider } from './serper.js';
import { DataForSeoProvider } from './dataforseo.js';
import { NoProviderConfiguredError, ValidationError } from '../errors.js';

/**
 * Multi-provider router: uses Serper primary and falls back to DataForSEO
 * on upstream outages/rate limits when configured.
 *
 * Margin guardrail: explicit `provider: "dataforseo"` is restricted to BYOK
 * DataForSEO credentials (`allowExplicitDataForSeo: true`). Non-BYOK users
 * receive DataForSEO strictly as emergency `auto` failover capped at depth <= 10.
 */
export class ProviderRouter {
  /**
   * @param {object} [options]
   * @param {string} [options.serperApiKey]
   * @param {string} [options.dataforseoLogin]
   * @param {string} [options.dataforseoPassword]
   * @param {boolean} [options.allowExplicitDataForSeo]
   * @param {number} [options.timeoutMs]
   * @param {number} [options.maxRetries]
   * @param {typeof fetch} [options.fetchImpl]
   * @param {(ms: number) => Promise<void>} [options.sleepImpl]
   * @param {SerperProvider} [options.serperProvider]
   * @param {DataForSeoProvider} [options.dataforseoProvider]
   */
  constructor(options = {}) {
    this.allowExplicitDataForSeo = options.allowExplicitDataForSeo ?? false;

    this.serper =
      options.serperProvider ||
      new SerperProvider({
        apiKey: options.serperApiKey,
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries,
        fetchImpl: options.fetchImpl,
        sleepImpl: options.sleepImpl,
      });

    this.dataforseo =
      options.dataforseoProvider ||
      new DataForSeoProvider({
        login: options.dataforseoLogin,
        password: options.dataforseoPassword,
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries,
        fetchImpl: options.fetchImpl,
        sleepImpl: options.sleepImpl,
      });
  }

  /**
   * Execute search across configured providers with automatic failover.
   * @param {ReturnType<import('../validation.js').normalizeSearchParams>} params
   */
  async search(params) {
    if (params.provider === 'serper') {
      const res = await this.serper.search(params);
      return { ...res, fallbackUsed: false };
    }

    if (params.provider === 'dataforseo') {
      if (!this.allowExplicitDataForSeo) {
        throw new ValidationError(
          'Explicit provider="dataforseo" requires BYOK DataForSEO credentials (dataforseoLogin and dataforseoPassword). Use provider="auto" for automatic failover.',
          { field: 'provider', value: 'dataforseo' },
        );
      }
      const res = await this.dataforseo.search(params, { capDepthAt10: false });
      return { ...res, fallbackUsed: false };
    }

    // provider === 'auto'
    const hasSerper = this.serper.isConfigured();
    const hasDataForSeo = this.dataforseo.isConfigured();

    if (!hasSerper && !hasDataForSeo) {
      throw new NoProviderConfiguredError();
    }

    if (hasSerper) {
      try {
        const res = await this.serper.search(params);
        return { ...res, fallbackUsed: false };
      } catch (primaryErr) {
        if (!hasDataForSeo) {
          throw primaryErr;
        }
        const fallbackRes = await this.dataforseo.search(params, {
          capDepthAt10: !this.allowExplicitDataForSeo,
        });
        return {
          ...fallbackRes,
          fallbackUsed: true,
          primaryError: {
            provider: 'serper',
            code: primaryErr.code || 'PROVIDER_ERROR',
            message: primaryErr.message,
          },
        };
      }
    }

    const res = await this.dataforseo.search(params, {
      capDepthAt10: !this.allowExplicitDataForSeo,
    });
    return { ...res, fallbackUsed: false };
  }
}

export { SerperProvider, DataForSeoProvider };
