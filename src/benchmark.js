import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { availableParallelism, arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { renderReport, runRefinement } from './analysis.mjs';
import { runSizeWorker } from './size-worker-client.js';
import { prisma } from './storage.js';

export { measureSize } from './benchmark-size.js';

export function scaleSizes(maxNodes) {
  const sizes = [];
  for (let size = 10; size <= maxNodes; size *= 10) sizes.push(size);
  if (sizes.at(-1) !== maxNodes) sizes.push(maxNodes);
  return sizes;
}

export function benchmarkOptions(args = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({
    args,
    options: {
      'max-nodes': { type: 'string', default: '100000' },
      repetitions: { type: 'string', default: '20' },
      'refinement-sizes': { type: 'string', default: '8' },
      seed: { type: 'string', default: '1' },
      'timeout-ms': { type: 'string', default: '30000' },
      'output-dir': { type: 'string', default: 'results' },
      url: { type: 'string', default: env.BENCHMARK_URL ?? 'http://127.0.0.1:3000' },
      'read-timing': { type: 'boolean', default: false },
      'compare-read-timing': { type: 'boolean', default: false },
      'timing-node-count': { type: 'string', default: '10000' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const number = (key, minimum, maximum = Number.MAX_SAFE_INTEGER) => {
    const value = Number(values[key]);
    if (!/^\d+$/.test(values[key]) || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw new Error(`--${key} must be an integer between ${minimum} and ${maximum}`);
    }
    return value;
  };
  const url = new URL(values.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('--url must be an HTTP or HTTPS application URL without credentials');
  }
  return {
    baseUrl: url.href,
    maxNodes: number('max-nodes', 1),
    repetitions: number('repetitions', 1),
    refinementSizes: number('refinement-sizes', 0),
    seed: number('seed', 0, 0xFFFFFFFF),
    timeoutMs: number('timeout-ms', 1, 2_147_483_647),
    outputDirectory: resolve(values['output-dir']),
    readTiming: values['read-timing'],
    compareReadTiming: values['compare-read-timing'],
    timingNodeCount: number('timing-node-count', 1),
    help: values.help,
  };
}

export async function withBenchmark(options, run) {
  const {
    baseUrl, timeoutMs, seed, maxNodes, repetitions, refinementSizes,
    readTiming, compareReadTiming, timingNodeCount,
  } = options;
  const fixtureDirectory = await mkdtemp(join(tmpdir(), 'hierarchy-fixtures-'));
  try {
    const health = await fetch(new URL('/health', baseUrl), { signal: AbortSignal.timeout(timeoutMs) });
    if (!health.ok) throw new Error(`Benchmark app returned HTTP ${health.status} from /health`);
    const [database] = await prisma.$queryRaw`
      SELECT current_setting('server_version') AS version,
        current_setting('shared_buffers') AS "sharedBuffers",
        current_setting('effective_cache_size') AS "effectiveCacheSize",
        current_setting('max_connections') AS "maxConnections"
    `;
    const browser = await chromium.launch();
    const browserVersion = browser.version();
    await browser.close();
    const require = createRequire(import.meta.url);
    const metadata = {
      startedAt: new Date().toISOString(),
      baseUrl,
      seed,
      maxNodes: compareReadTiming ? timingNodeCount : maxNodes,
      repetitions,
      refinementSizes: compareReadTiming ? 0 : refinementSizes,
      timeoutMs,
      ...(readTiming && { readTiming }),
      ...(compareReadTiming && { compareReadTiming }),
      ...((compareReadTiming || readTiming) && { timingNodeCount }),
      machine: {
        platform: platform(),
        architecture: arch(),
        release: release(),
        cpu: cpus()[0]?.model ?? null,
        availableParallelism: availableParallelism(),
        memoryBytes: totalmem(),
        nodeVersion: process.version,
      },
      browser: {
        engine: 'Chromium',
        version: browserVersion,
        playwright: require('playwright/package.json').version,
        viewport: { width: 1280, height: 720 },
      },
      database,
    };
    return await run({
      metadata,
      measureSize: overrides => runSizeWorker({
        baseUrl, fixtureDirectory, repetitions, seed, timeoutMs, readTiming, compareReadTiming, ...overrides,
      }, {
        cleanup: ids => prisma.hierarchy.deleteMany({ where: { id: { in: ids } } }),
      }),
    });
  } finally {
    try {
      await prisma.$disconnect();
    } finally {
      await rm(fixtureDirectory, { recursive: true, force: true });
    }
  }
}

export async function saveTrials(outputDirectory, metadata, trials) {
  await mkdir(outputDirectory, { recursive: true });
  return saveArtifact(outputDirectory, 'trials.json', JSON.stringify({ metadata, trials }, null, 2));
}

async function saveArtifact(outputDirectory, name, contents) {
  const destination = join(outputDirectory, name);
  const temp = `${destination}.${process.pid}.tmp`;
  await writeFile(temp, contents);
  await rename(temp, destination);
  return destination;
}

async function main() {
  const options = benchmarkOptions();
  if (options.help) {
    console.log('Usage: npm run benchmark -- [--max-nodes 100000] [--repetitions 20] [--refinement-sizes 8] [--seed 1] [--timeout-ms 30000] [--output-dir results] [--url URL] [--read-timing | --compare-read-timing] [--timing-node-count 10000]\n--compare-read-timing runs only reads, paired at exactly --timing-node-count.\n--timeout-ms applies to page, GraphQL, and startup health checks. Imports use their database transaction limits.');
    return;
  }
  await withBenchmark(options, async ({ metadata, measureSize }) => {
    const trials = [];
    const sizes = options.compareReadTiming ? [options.timingNodeCount] : scaleSizes(options.maxNodes);
    for (const nodeCount of sizes) {
      trials.push(...await measureSize({ nodeCount }));
      await saveTrials(options.outputDirectory, metadata, trials);
    }
    let batch = 0;
    const { analysis, measurements } = await runRefinement(trials, async ({ nodeCount }) => {
      const additional = await measureSize({ nodeCount, batch: ++batch });
      trials.push(...additional);
      await saveTrials(options.outputDirectory, metadata, trials);
      return additional;
    }, {
      maxSizes: metadata.refinementSizes,
      maxTrialsPerSize: options.repetitions * 2,
    });
    const analysisPath = await saveArtifact(options.outputDirectory, 'analysis.json',
      JSON.stringify({ ...analysis, measurements }, null, 2));
    const reportPath = await saveArtifact(options.outputDirectory, 'report.html',
      renderReport(analysis, { metadata: { ...metadata, measurements }, timingNodeCount: options.timingNodeCount }));
    console.log(JSON.stringify({
      results: join(options.outputDirectory, 'trials.json'),
      analysis: analysisPath,
      report: reportPath,
      trials: trials.length,
      failures: trials.filter(trial => trial.status !== 'ok').length,
    }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    if (error.cause?.code === 'ECONNREFUSED') console.error('Start the benchmark app and check --url or BENCHMARK_URL.');
    process.exitCode = 1;
  }
}
