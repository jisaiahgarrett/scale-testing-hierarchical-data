import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Prisma } from '@prisma/client';
import { nearestRankP75 } from './percentiles.js';
import { prisma, prepareHierarchy, storageFormats, writeHierarchy } from './storage.js';
import { readWorkbook } from './workbook.js';

const storedValues = {
  adjacency: Prisma.sql`
    SELECT SUM(pg_column_size("hierarchyId") + pg_column_size(id)
      + COALESCE(pg_column_size("parentId"), 0) + pg_column_size(label)
      + COALESCE(pg_column_size(description), 0) + pg_column_size("sortOrder"))
    FROM "AdjacencyNode" WHERE "hierarchyId" = `,
  protobuf: Prisma.sql`
    SELECT pg_column_size("hierarchyId") + pg_column_size(payload)
    FROM "ProtobufHierarchy" WHERE "hierarchyId" = `,
  json: Prisma.sql`
    SELECT pg_column_size("hierarchyId") + pg_column_size(payload)
    FROM "JsonHierarchy" WHERE "hierarchyId" = `,
  ltree: Prisma.sql`
    SELECT SUM(pg_column_size("hierarchyId") + pg_column_size(path)
      + pg_column_size(label) + COALESCE(pg_column_size(description), 0)
      + pg_column_size("sortOrder"))
    FROM "LtreeNode" WHERE "hierarchyId" = `,
};

async function measureFootprint(hierarchy, db) {
  const { id, storage } = hierarchy;
  const [{ bytes }] = await db.$queryRaw`
    SELECT pg_column_size(id) + pg_column_size("nodeCount") + pg_column_size(storage)
      + COALESCE((${storedValues[storage]}${id}::uuid), 0) AS bytes
    FROM "Hierarchy" WHERE id = ${id}::uuid
  `;
  return Number(bytes);
}

export async function measureImport({ workbookPath, storage, db = prisma, retain = false, onCommit }) {
  const start = performance.now();
  const nodes = await readWorkbook(workbookPath);
  const parsed = performance.now();
  const prepared = prepareHierarchy(nodes, storage);
  const preparedAt = performance.now();
  const hierarchy = await writeHierarchy(prepared, db);
  const committed = performance.now();

  let keepHierarchy = false;
  try {
    await onCommit?.(hierarchy.id);
    const databaseFootprintBytes = await measureFootprint(hierarchy, db);
    keepHierarchy = retain;
    return {
      workload: 'import',
      variant: hierarchy.storage,
      nodeCount: hierarchy.nodeCount,
      status: 'ok',
      hierarchyId: hierarchy.id,
      metrics: {
        totalImportMs: committed - start,
        parseAndValidateMs: parsed - start,
        prepareMs: preparedAt - parsed,
        databaseWriteMs: committed - preparedAt,
        databaseFootprintBytes,
      },
    };
  } finally {
    if (!keepHierarchy) await db.hierarchy.delete({ where: { id: hierarchy.id } });
  }
}

function randomTrialOrder(repetitions, seed) {
  let state = seed;
  return Array.from({ length: repetitions }, () => {
    const order = [...storageFormats];
    for (let index = order.length - 1; index > 0; index--) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const swap = Math.floor(state / 2 ** 32 * (index + 1));
      [order[index], order[swap]] = [order[swap], order[index]];
    }
    return order;
  }).flat();
}

function summarizeImports(trials) {
  return storageFormats.map(variant => {
    const samples = trials.filter(trial => trial.variant === variant).map(trial => trial.metrics);
    const p75 = (key) => nearestRankP75(samples.map(sample => sample[key]).sort((a, b) => a - b));
    return {
      variant,
      sampleCount: samples.length,
      p75TotalImportMs: p75('totalImportMs'),
      p75ParseAndValidateMs: p75('parseAndValidateMs'),
      p75PrepareMs: p75('prepareMs'),
      p75DatabaseWriteMs: p75('databaseWriteMs'),
      p75DatabaseFootprintBytes: p75('databaseFootprintBytes'),
    };
  });
}

const usage = 'Usage: npm run benchmark:import -- <workbook.xlsx> [--repetitions N] [--seed N]';

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repetitions: { type: 'string', default: '20' },
      seed: { type: 'string', default: '1' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1) throw new Error(usage);
  const [workbookPath] = positionals;
  const repetitions = Number(values.repetitions);
  const seed = Number(values.seed);
  if (!/^\d+$/.test(values.repetitions) || !Number.isSafeInteger(repetitions) || repetitions < 1) {
    throw new Error('Expected a positive integer for --repetitions');
  }
  if (!/^\d+$/.test(values.seed) || !Number.isSafeInteger(seed) || seed > 0xFFFFFFFF) {
    throw new Error('Expected an unsigned 32-bit integer for --seed');
  }

  await prisma.$connect();
  const trials = [];
  for (const storage of randomTrialOrder(repetitions, seed)) {
    trials.push(await measureImport({ workbookPath, storage }));
  }
  console.log(JSON.stringify({ seed, repetitions, trials, summaries: summarizeImports(trials) }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
