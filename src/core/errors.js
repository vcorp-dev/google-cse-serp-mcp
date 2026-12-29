/**
 * Structured error hierarchy emitting exact Google APIs (customsearch/v1) error envelopes:
 * { error: { code, message, errors: [{ message, domain, reason }], status } }
 */

const HTTP_TO_GOOGLE_STATUS = Object.freeze({
  400: 'INVALID_ARGUMENT',
  401: 'UNAUTHENTICATED',
  402: 'RESOURCE_EXHAUSTED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  405: 'UNIMPLEMENTED',
  408: 'DEADLINE_EXCEEDED',
  413: 'INVALID_ARGUMENT',
  429: 'RESOURCE_EXHAUSTED',
  500: 'INTERNAL',
  502: 'UNAVAILABLE',
  503: 'UNAVAILABLE',
  504: 'DEADLINE_EXCEEDED',
});

export function httpStatusToGoogleStatus(statusCode) {
  return HTTP_TO_GOOGLE_STATUS[statusCode] || 'INTERNAL';
}

export class SearchError extends Error {
  /**
   * @param {string} message
   * @param {object} [options]
   * @param {string} [options.code]
   * @param {string} [options.reason]
   * @param {string} [options.domain]
   * @param {number} [options.statusCode]
   * @param {string} [options.grpcStatus]
   * @param {boolean} [options.retryable]
   * @param {string} [options.provider]
   * @param {object} [options.details]
   * @param {unknown} [options.cause]
   */
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = this.constructor.name;
    this.code = options.code || 'SEARCH_ERROR';
    this.reason = options.reason || this.code;
    this.domain = options.domain || 'global';
    this.statusCode = options.statusCode ?? 500;
    this.grpcStatus = options.grpcStatus || httpStatusToGoogleStatus(this.statusCode);
    this.retryable = Boolean(options.retryable);
    this.provider = options.provider || undefined;
    this.details = options.details || undefined;
  }

  toJSON() {
    return {
      error: {
        code: this.statusCode,
        message: this.message,
        errors: [
          {
            message: this.message,
            domain: this.domain,
            reason: this.reason,
          },
        ],
        status: this.grpcStatus,
        ...(this.provider ? { provider: this.provider } : {}),
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export class ValidationError extends SearchError {
  constructor(message, details = undefined) {
    super(message, {
      code: 'INVALID_INPUT',
      reason: 'invalid',
      statusCode: 400,
      grpcStatus: 'INVALID_ARGUMENT',
      retryable: false,
      details,
    });
  }
}

export class ProviderAuthError extends SearchError {
  constructor(message, provider, statusCode = 401) {
    super(message, {
      code: 'PROVIDER_AUTH_ERROR',
      reason: statusCode === 403 ? 'forbidden' : 'authError',
      statusCode,
      grpcStatus: statusCode === 403 ? 'PERMISSION_DENIED' : 'UNAUTHENTICATED',
      retryable: false,
      provider,
    });
  }
}

export class PaymentRequiredError extends SearchError {
  constructor(message, details = undefined) {
    super(message, {
      code: 'CHARGE_LIMIT_EXCEEDED',
      reason: 'chargeLimitExceeded',
      statusCode: 402,
      grpcStatus: 'RESOURCE_EXHAUSTED',
      retryable: false,
      details,
    });
  }
}

export class PayloadTooLargeError extends SearchError {
  constructor(message = 'Request body exceeds 1 MB limit.') {
    super(message, {
      code: 'PAYLOAD_TOO_LARGE',
      reason: 'payloadTooLarge',
      statusCode: 413,
      grpcStatus: 'INVALID_ARGUMENT',
      retryable: false,
    });
  }
}

export class RateLimitError extends SearchError {
  /**
   * @param {string} message
   * @param {string} provider
   * @param {number} [retryAfterMs]
   */
  constructor(message, provider, retryAfterMs = undefined) {
    super(message, {
      code: 'RATE_LIMITED',
      reason: 'rateLimitExceeded',
      statusCode: 429,
      grpcStatus: 'RESOURCE_EXHAUSTED',
      retryable: true,
      provider,
      details: retryAfterMs ? { retryAfterMs } : undefined,
    });
    this.retryAfterMs = retryAfterMs;
  }
}

export class TimeoutError extends SearchError {
  constructor(message, provider, timeoutMs) {
    super(message, {
      code: 'UPSTREAM_TIMEOUT',
      reason: 'backendTimeout',
      statusCode: 504,
      grpcStatus: 'DEADLINE_EXCEEDED',
      retryable: true,
      provider,
      details: { timeoutMs },
    });
  }
}

export class ProviderUnavailableError extends SearchError {
  constructor(message, provider, statusCode = 502, details = undefined, retryable = true) {
    super(message, {
      code: 'PROVIDER_UNAVAILABLE',
      reason: retryable ? 'backendError' : 'badRequest',
      statusCode,
      grpcStatus: httpStatusToGoogleStatus(statusCode),
      retryable,
      provider,
      details,
    });
  }
}

export class NoProviderConfiguredError extends SearchError {
  constructor(
    message = 'No search provider credentials configured. Set SERPER_API_KEY or DATAFORSEO_LOGIN/DATAFORSEO_PASSWORD.',
  ) {
    super(message, {
      code: 'NO_PROVIDER_CONFIGURED',
      reason: 'notConfigured',
      statusCode: 503,
      grpcStatus: 'UNAVAILABLE',
      retryable: false,
    });
  }
}
