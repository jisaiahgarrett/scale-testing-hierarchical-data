import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { serverTimingStages } from './read-timing.js';

const firstRowSelector = '[data-hierarchy-row]';
const vitalsScriptPath = createRequire(import.meta.url).resolve('web-vitals');
const browserTimingStages = [
  'responseJsonParseMs', 'apolloResultProcessingMs', 'apolloCacheWriteMs',
  'base64DecodeMs', 'protobufDecodeMs', 'storedJsonParseMs', 'pathConversionMs', 'dataToFirstRowsMs',
];

function completeTimings(stages, getValue) {
  return Object.fromEntries(stages.map(stage => {
    const value = getValue(stage);
    return [stage, Number.isFinite(value) ? value : null];
  }));
}

function missingExpectedStages(timings, responseFormat, storage) {
  const server = ['postgresReadMs', 'graphqlMs', 'responseJsonSerializeMs'];
  const browser = ['responseJsonParseMs', 'apolloResultProcessingMs', 'apolloCacheWriteMs', 'dataToFirstRowsMs'];
  if (responseFormat === 'protobuf') {
    server.push('base64EncodeMs');
    if (storage && storage !== 'protobuf') server.push('protobufEncodeMs');
    browser.push('base64DecodeMs', 'protobufDecodeMs');
  }
  if (storage === 'json' && responseFormat !== 'text') server.push('storageJsonParseMs');
  if (storage === 'protobuf' && responseFormat !== 'protobuf') server.push('storageProtobufDecodeMs');
  if (responseFormat === 'path') browser.push('pathConversionMs');
  if (responseFormat === 'text') browser.push('storedJsonParseMs');
  const network = ['requestStartMs', 'responseStartMs', 'responseEndMs'];
  return Object.entries({ server, network, browser }).flatMap(([group, stages]) =>
    stages.filter(stage => timings[group][stage] === null).map(stage => `${group}.${stage}`));
}

function observeRead(firstRowSelector) {
  const metrics = { firstRowsMs: null, lcpMs: null, inpMs: null, cls: null };
  globalThis.hierarchyReadMetrics = metrics;
  const { onLCP, onINP, onCLS } = globalThis.webVitals;
  onLCP(({ value }) => { metrics.lcpMs = value; }, { reportAllChanges: true });
  onINP(({ value }) => { metrics.inpMs = value; }, {
    reportAllChanges: true,
    durationThreshold: 16,
  });
  onCLS(({ value }) => { metrics.cls = value; }, { reportAllChanges: true });

  const visibility = new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio <= 0) return;
    metrics.firstRowsMs = entry.time;
    visibility.disconnect();
  });
  const insertions = new MutationObserver(() => {
    const row = document.querySelector(firstRowSelector);
    if (!row) return;
    insertions.disconnect();
    visibility.observe(row);
  });
  insertions.observe(document, { childList: true, subtree: true });
}

async function installObservers(page) {
  const script = await readFile(vitalsScriptPath, 'utf8');
  await page.addInitScript({
    content: `${script}\n(${observeRead})(${JSON.stringify(firstRowSelector)});`,
  });
}

async function withReadPage(
  { browser, baseUrl, hierarchyId, responseFormat = 'typed', storage, timeoutMs = 30_000, readTiming = false },
  measure,
) {
  const url = new URL('/', baseUrl);
  url.searchParams.set('id', hierarchyId);
  if (responseFormat !== 'typed') url.searchParams.set('payload', responseFormat);
  const endpoint = new URL('/graphql', url).href;
  const timedRead = measure && readTiming;
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    context.setDefaultTimeout(timeoutMs);
    const page = await context.newPage();
    if (measure) await installObservers(page);
    if (timedRead) {
      await page.addInitScript(() => { globalThis.hierarchyReadTimingEnabled = true; });
    }

    let requests = 0;
    page.on('request', request => {
      if (request.url() === endpoint && request.method() === 'POST') requests++;
    });
    const response = page.waitForResponse(candidate =>
      candidate.url() === endpoint && candidate.request().method() === 'POST',
    );
    const [navigation, graphqlResponse] = await Promise.all([
      page.goto(url.href, { waitUntil: 'domcontentloaded' }),
      response,
    ]);
    if (!navigation?.ok()) throw new Error(`Hierarchy page returned HTTP ${navigation?.status()}`);
    if (!graphqlResponse.ok()) throw new Error(`GraphQL returned HTTP ${graphqlResponse.status()}`);

    const row = page.locator(firstRowSelector).first();
    const alert = page.getByRole('alert').first();
    await row.or(alert).waitFor({ state: 'visible' });
    if (await alert.isVisible()) throw new Error(await alert.innerText());
    if (!measure) return;

    await page.waitForFunction(() => globalThis.hierarchyReadMetrics.firstRowsMs !== null);
    await expandFirstBranch(page);
    await page.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => requestIdleCallback(resolve, { timeout: 100 })));
    }));
    if (requests !== 1) throw new Error(`Expected one full-hierarchy GraphQL request, received ${requests}`);

    const metrics = await page.evaluate(({ endpoint, timedRead }) => {
      const resource = performance.getEntriesByName(endpoint, 'resource').at(0);
      const result = {
        ...globalThis.hierarchyReadMetrics,
        transferredBytes: resource?.transferSize ?? null,
        compressedBytes: resource?.encodedBodySize ?? null,
        uncompressedBytes: resource?.decodedBodySize ?? null,
      };
      if (timedRead) {
        const { dataAvailableAtMs, ...browserTimings } = globalThis.hierarchyBrowserReadTimings ?? {};
        result.timings = {
          network: {
            requestStartMs: resource?.requestStart || null,
            responseStartMs: resource?.responseStart || null,
            responseEndMs: resource?.responseEnd || null,
          },
          browser: {
            ...browserTimings,
            dataToFirstRowsMs: Number.isFinite(dataAvailableAtMs)
              ? result.firstRowsMs - dataAvailableAtMs
              : null,
          },
        };
      }
      return result;
    }, { endpoint, timedRead });
    if (timedRead) {
      const header = await graphqlResponse.headerValue('server-timing');
      const values = new Map((header ?? '').split(',').map(entry => {
        const [name, duration] = entry.trim().split(';dur=');
        return [name, Number(duration)];
      }));
      const { timings } = metrics;
      timings.server = completeTimings(serverTimingStages, stage => values.get(stage));
      timings.browser = completeTimings(browserTimingStages, stage => timings.browser[stage]);
      timings.missingStages = missingExpectedStages(timings, responseFormat, storage);
    }
    return metrics;
  } finally {
    await context.close();
  }
}

async function expandFirstBranch(page) {
  const button = page.locator('[data-expand-node]').first();
  if (!await button.isVisible()) return;
  const table = page.getByRole('table', { name: 'Hierarchy' });
  const collapsedRows = Number(await table.getAttribute('aria-rowcount'));
  await button.click();
  await page.waitForFunction(({ selector, collapsedRows }) => {
    const expanded = document.querySelector(selector);
    const rowCount = Number(expanded?.closest('[role="table"]')?.getAttribute('aria-rowcount'));
    return expanded?.getAttribute('aria-expanded') === 'true' && rowCount > collapsedRows;
  }, { selector: '[data-expand-node]', collapsedRows });
}

/** Warm the same server and database read path without retaining a browser cache. */
export async function warmRead(options) {
  await withReadPage(options, false);
}

/** Measure a full-hierarchy read and its first branch expansion in a fresh context. */
export async function measureRead(options) {
  return withReadPage(options, true);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baseUrl, hierarchyId, responseFormat] = process.argv.slice(2);
  if (!baseUrl || !hierarchyId || ![undefined, 'typed', 'protobuf', 'path', 'text'].includes(responseFormat)) {
    console.error('Usage: node src/read-benchmark.js <app-url> <hierarchy-id> [typed|protobuf|path|text]');
    process.exitCode = 1;
  } else {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      const options = { browser, baseUrl, hierarchyId, responseFormat };
      await warmRead(options);
      console.log(JSON.stringify(await measureRead(options)));
    } finally {
      await browser.close();
    }
  }
}
