/*
 * GradeFlow — public API client.
 *
 * Uses DummyJSON's free, key-less Quotes API:
 *   GET https://dummyjson.com/quotes/random
 * Response shape: { id, quote, author }
 *
 * The rest of the app never depends on the network being available: callers
 * catch errors, keep any cached quote, and fall back to FALLBACK_QUOTE.
 */
(function (root, factory) {
  'use strict';

  const api = factory();

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.GradeFlow = Object.assign(root.GradeFlow || {}, { api: api });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const QUOTE_ENDPOINT = 'https://dummyjson.com/quotes/random';
  const REQUEST_TIMEOUT_MS = 8000;

  const FALLBACK_QUOTE = Object.freeze({
    id: 'offline-fallback',
    quote: 'It always seems impossible until it is done.',
    author: 'Nelson Mandela',
  });

  /** Validates and trims the API payload before it reaches the DOM. */
  function normalizeQuotePayload(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('The quotes API returned an empty response.');
    }

    const quote = typeof payload.quote === 'string' ? payload.quote.trim() : '';
    const author = typeof payload.author === 'string' ? payload.author.trim() : '';

    if (!quote || !author) {
      throw new Error('The quotes API returned an unexpected format.');
    }

    return {
      id: payload.id === undefined || payload.id === null ? null : payload.id,
      quote: quote,
      author: author,
    };
  }

  /**
   * Fetches one random quote with an AbortController timeout.
   * `options.fetchImpl` and `options.timeoutMs` are injectable for tests.
   */
  async function fetchRandomQuote(options) {
    const settings = options || {};
    const fetchImpl = settings.fetchImpl || (typeof fetch === 'function' ? fetch : null);

    if (!fetchImpl) {
      throw new Error('fetch() is not supported in this browser.');
    }

    const controller = new AbortController();
    const timeoutMs = typeof settings.timeoutMs === 'number' ? settings.timeoutMs : REQUEST_TIMEOUT_MS;
    let timedOut = false;

    const timeoutId = setTimeout(function () {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const response = await fetchImpl(QUOTE_ENDPOINT, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error('The quotes API responded with HTTP ' + response.status + '.');
      }

      const payload = await response.json();
      return normalizeQuotePayload(payload);
    } catch (error) {
      if (timedOut) {
        throw new Error('The quotes API took too long to respond.');
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return {
    QUOTE_ENDPOINT: QUOTE_ENDPOINT,
    REQUEST_TIMEOUT_MS: REQUEST_TIMEOUT_MS,
    FALLBACK_QUOTE: FALLBACK_QUOTE,
    normalizeQuotePayload: normalizeQuotePayload,
    fetchRandomQuote: fetchRandomQuote,
  };
});
