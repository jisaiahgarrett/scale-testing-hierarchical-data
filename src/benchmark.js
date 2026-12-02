import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { availableParallelism, arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { renderReport, runRefinement } from './analysis.mjs';
import { seededRandom, writeFixture } from './benchmark-fixture.js';
import { measureImport as measureWorkbookImport } from './import-benchmark.js';
import { fromPathRecords } from './paths.js';
import { decodeNodes } from './protobuf.js';
import { measureRead, warmRead } from './read-benchmark.js';
import { prepareHierarchy, prisma, storageFormats, writeHierarchy } from './storage.js';
import { readWorkbook } from './workbook.js';

const responseFields = {
  typed: 'nodes { id parentId label description sortOrder }',
  protobuf: 'protobuf',
  path: 'paths { path label description sortOrder }',
};

const readCases = storageFormats.flatMap(storage =>
  (storage === 'ltree' ? ['path'] : ['typed', 'protobuf']).map(responseFormat => ({
    workload: 'read',
    variant: `${storage}/${responseFormat}`,
    storage,
    responseFormat,
  })),
);

function digestNodes(nodes) {
  const hash = createHash('sha256');
  for (const { id, parentId, label, description, sortOrder } of nodes) {
    hash.update(JSON.stringify([id, parentId, label, description, sortOrder]));
  }
  return hash.digest('hex');
}

async function verifyRead({ baseUrl, hierarchyId, responseFormat, nodeCount, expectedDigest, timeoutMs }) {
  const result = await fetch(new URL('/graphql', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `query Verify($id: ID!) { hierarchy(id: $id) {
        nodeCount ${responseFields[responseFormat]}
      } }`,
      variables: { id: hierarchyId },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!result.ok) throw new Error(`GraphQL verification returned HTTP ${result.status}`);
  const { data, errors } = await result.json();
  if (errors?.length) throw new Error(errors.map(error => error.message).join('; '));
  const hierarchy = data?.hierarchy;
  if (hierarchy?.nodeCount !== nodeCount) throw new Error('Unexpected hierarchy size');
  let nodes;
  if (responseFormat === 'protobuf') {
    nodes = decodeNodes(Buffer.from(hierarchy.protobuf, 'base64'));
  } else if (responseFormat === 'path') {
    nodes = fromPathRecords(hierarchy.paths);
  } else {
    nodes = hierarchy.nodes;
  }
  if (nodes.length !== nodeCount || digestNodes(nodes) !== expectedDigest) {
    throw new Error('GraphQL hierarchy differs from the workbook');
  }
}

function shuffledTrials(cases, repetitions, seed) {
  const random = seededRandom(seed);
  const trials = Array.from({ length: repetitions }, (_, index) =>
    cases.map(candidate => ({ ...candidate, repetition: index + 1 })),
  ).flat();
  for (let index = trials.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [trials[index], trials[other]] = [trials[other], trials[index]];
  }
  return trials;
}

function failedTrial({ workload, variant, repetition }, nodeCount, error) {
  const message = error?.message ?? String(error);
  let status = 'error';
  if (error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT' ||
      error?.cause?.code === 'ETIMEDOUT') status = 'timeout';
  if (/out of memory|heap limit|allocation failed|(?:^|\s)ENOMEM(?:\s|$)/i.test(message)) status = 'memory';
  return { workload, variant, nodeCount, repetition, status, error: message };
}

export async function measureSize({
  browser, baseUrl, fixtureDirectory, nodeCount, repetitions, seed, timeoutMs,
  batch = 0, measureImport, db = prisma,
}) {
  const workbookPath = join(fixtureDirectory, `hierarchy-${nodeCount}.xlsx`);
  const cases = [...readCases];
  if (measureImport) {
    for (const storage of storageFormats) {
      cases.push({ workload: 'import', variant: storage, storage });
    }
  }
  const schedule = shuffledTrials(cases, repetitions, seed ^ nodeCount ^ Math.imul(batch, 0x9E3779B9));
  const hierarchyIds = new Map();
  const errors = new Map();

  try {
    let nodes;
    try {
      await writeFixture({ path: workbookPath, nodeCount, seed });
      nodes = await readWorkbook(workbookPath);
      if (nodes.length !== nodeCount) throw new Error(`Expected ${nodeCount} nodes, imported ${nodes.length}`);
    } catch (error) {
      return schedule.map(candidate => failedTrial(candidate, nodeCount, error));
    }

    const expectedDigest = digestNodes(nodes);
    for (const storage of storageFormats) {
      try {
        const hierarchy = await writeHierarchy(prepareHierarchy(nodes, storage), db);
        hierarchyIds.set(storage, hierarchy.id);
      } catch (error) {
        errors.set(storage, error);
      }
    }
    nodes = null;

    for (const { storage, responseFormat, variant } of readCases) {
      if (errors.has(storage)) continue;
      const options = { browser, baseUrl, hierarchyId: hierarchyIds.get(storage), responseFormat, timeoutMs };
      try {
        await verifyRead({ ...options, nodeCount, expectedDigest });
        await warmRead(options);
      } catch (error) {
        errors.set(variant, error);
      }
    }

    const trials = [];
    for (const candidate of schedule) {
      const { workload, variant, storage, responseFormat, repetition } = candidate;
      try {
        if (workload === 'import') {
          const { hierarchyId: _hierarchyId, ...trial } = await measureImport({ workbookPath, storage, db });
          if (trial.nodeCount !== nodeCount) throw new Error('Workbook import reported an unexpected node count');
          trials.push({ ...trial, repetition });
        } else {
          const failure = errors.get(variant) ?? errors.get(storage);
          if (failure) throw failure;
          const metrics = await measureRead({
            browser, baseUrl, hierarchyId: hierarchyIds.get(storage), responseFormat, timeoutMs,
          });
          trials.push({ workload, variant, nodeCount, repetition, status: 'ok', metrics });
        }
      } catch (error) {
        trials.push(failedTrial(candidate, nodeCount, error));
      }
    }
    return trials;
  } finally {
    if (hierarchyIds.size) {
      await db.hierarchy.deleteMany({ where: { id: { in: [...hierarchyIds.values()] } } });
    }
  }
}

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
    help: values.help,
  };
}

export async function withBenchmark(options, run) {
  const { baseUrl, timeoutMs, seed, maxNodes, repetitions, refinementSizes } = options;
  const fixtureDirectory = await mkdtemp(join(tmpdir(), 'hierarchy-fixtures-'));
  let browser;
  try {
    const health = await fetch(new URL('/health', baseUrl), { signal: AbortSignal.timeout(timeoutMs) });
    if (!health.ok) throw new Error(`Benchmark app returned HTTP ${health.status} from /health`);
    const [database] = await prisma.$queryRaw`
      SELECT current_setting('server_version') AS version,
        current_setting('shared_buffers') AS "sharedBuffers",
        current_setting('effective_cache_size') AS "effectiveCacheSize",
        current_setting('max_connections') AS "maxConnections"
    `;
    browser = await chromium.launch();
    const require = createRequire(import.meta.url);
    const metadata = {
      startedAt: new Date().toISOString(),
      baseUrl,
      seed,
      maxNodes,
      repetitions,
      refinementSizes,
      timeoutMs,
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
        version: browser.version(),
        playwright: require('playwright/package.json').version,
        viewport: { width: 1280, height: 720 },
      },
      database,
    };
    return await run({
      metadata,
      measureSize: overrides => measureSize({
        browser, baseUrl, fixtureDirectory, repetitions, seed, timeoutMs,
        measureImport: measureWorkbookImport, ...overrides,
      }),
    });
  } finally {
    try {
      await browser?.close();
    } finally {
      try {
        await prisma.$disconnect();
      } finally {
        await rm(fixtureDirectory, { recursive: true, force: true });
      }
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
    console.log('Usage: npm run benchmark -- [--max-nodes 100000] [--repetitions 20] [--refinement-sizes 8] [--seed 1] [--timeout-ms 30000] [--output-dir results] [--url URL]');
    return;
  }
  await withBenchmark(options, async ({ metadata, measureSize }) => {
    const trials = [];
    for (const nodeCount of scaleSizes(options.maxNodes)) {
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
      maxSizes: options.refinementSizes,
      maxTrialsPerSize: options.repetitions * 2,
    });
    const analysisPath = await saveArtifact(options.outputDirectory, 'analysis.json',
      JSON.stringify({ ...analysis, measurements }, null, 2));
    const reportPath = await saveArtifact(options.outputDirectory, 'report.html',
      renderReport(analysis, { metadata: { ...metadata, measurements } }));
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
