export function createBrowserReadTiming() {
  if (globalThis.hierarchyReadTimingEnabled !== true) return undefined;

  const timings = {
    responseJsonParseMs: null,
    apolloResultProcessingMs: null,
    apolloCacheWriteMs: null,
    base64DecodeMs: null,
    protobufDecodeMs: null,
    storedJsonParseMs: null,
    pathConversionMs: null,
    dataAvailableAtMs: null,
  };
  globalThis.hierarchyBrowserReadTimings = timings;
  let responseParsedAt = null;

  function measure(stage, operation) {
    const startedAt = performance.now();
    try {
      return operation();
    } finally {
      timings[stage] ??= performance.now() - startedAt;
    }
  }

  async function timedFetch(...args) {
    const response = await globalThis.fetch(...args);
    const readText = response.text.bind(response);
    response.text = () => {
      const body = readText();
      const then = body.then;
      // Apollo Client 4.3.8 HttpLink parses JSON synchronously in response.text().then.
      // If that contract changes, the benchmark reports the missing parse observation.
      body.then = (consume, reject) => then.call(body, text => {
        if (typeof consume !== 'function') return text;
        const parse = JSON.parse;
        JSON.parse = (value, reviver) => {
          if (value !== text || responseParsedAt !== null) return parse(value, reviver);
          try {
            return measure('responseJsonParseMs', () => parse(value, reviver));
          } finally {
            responseParsedAt = performance.now();
          }
        };
        try {
          return consume(text);
        } finally {
          JSON.parse = parse;
        }
      }, reject);
      return body;
    };
    return response;
  }

  function markDataAvailable() {
    if (timings.dataAvailableAtMs !== null) return;
    timings.dataAvailableAtMs = performance.now();
    if (responseParsedAt !== null) {
      timings.apolloResultProcessingMs = timings.dataAvailableAtMs - responseParsedAt;
    }
  }

  function instrumentCache(cache) {
    const write = cache.write;
    cache.write = function (...args) {
      if (responseParsedAt === null || timings.dataAvailableAtMs !== null) {
        return write.apply(this, args);
      }
      const startedAt = performance.now();
      try {
        return write.apply(this, args);
      } finally {
        timings.apolloCacheWriteMs = (timings.apolloCacheWriteMs ?? 0) + (performance.now() - startedAt);
      }
    };
  }

  return { measure, timedFetch, markDataAvailable, instrumentCache };
}
