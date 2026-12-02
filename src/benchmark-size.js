import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { failedTrial, readCases, trialSchedule } from './benchmark-cases.js';
import { writeFixture } from './benchmark-fixture.js';
import { hierarchyNodes, hierarchyOperation, hierarchyVariables } from './hierarchy-response.js';
import { measureRead, warmRead } from './read-benchmark.js';
import { prepareHierarchy, prisma, storageFormats, writeHierarchy } from './storage.js';
import { readWorkbook } from './workbook.js';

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
      query: hierarchyOperation,
      variables: hierarchyVariables(hierarchyId, responseFormat),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!result.ok) throw new Error(`GraphQL verification returned HTTP ${result.status}`);
  const { data, errors } = await result.json();
  if (errors?.length) throw new Error(errors.map(error => error.message).join('; '));
  const hierarchy = data?.hierarchy;
  if (hierarchy?.nodeCount !== nodeCount) throw new Error('Unexpected hierarchy size');
  const nodes = hierarchyNodes(hierarchy);
  if (nodes?.length !== nodeCount || digestNodes(nodes) !== expectedDigest) {
    throw new Error('GraphQL hierarchy differs from the workbook');
  }
}

export async function measureSize({
  browser, baseUrl, fixtureDirectory, nodeCount, repetitions, seed, timeoutMs,
  batch = 0, readTiming = false, compareReadTiming = false, measureImport, db = prisma, onTrial, onCommit,
}) {
  const workbookPath = join(fixtureDirectory, `hierarchy-${nodeCount}.xlsx`);
  const schedule = trialSchedule({ nodeCount, repetitions, seed, batch, readTiming, compareReadTiming }, Boolean(measureImport));
  const trials = [];
  async function record(trial) {
    trials.push(trial);
    await onTrial?.(trial);
  }
  const hierarchyIds = new Map();
  const errors = new Map();

  try {
    let nodes;
    try {
      await writeFixture({ path: workbookPath, nodeCount, seed });
      nodes = await readWorkbook(workbookPath);
      if (nodes.length !== nodeCount) throw new Error(`Expected ${nodeCount} nodes, imported ${nodes.length}`);
    } catch (error) {
      for (const candidate of schedule) await record(failedTrial(candidate, nodeCount, error));
      return trials;
    }

    const expectedDigest = digestNodes(nodes);
    for (const storage of storageFormats) {
      try {
        const hierarchy = await writeHierarchy(prepareHierarchy(nodes, storage), db);
        hierarchyIds.set(storage, hierarchy.id);
        await onCommit?.(hierarchy.id);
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

    for (const candidate of schedule) {
      const { workload, variant, storage, responseFormat, repetition, readTimingEnabled, readTimingRequested } = candidate;
      let trialRecord;
      try {
        if (workload === 'import') {
          const { hierarchyId: _hierarchyId, ...trial } = await measureImport({ workbookPath, storage, db, onCommit });
          if (trial.nodeCount !== nodeCount) throw new Error('Workbook import reported an unexpected node count');
          trialRecord = { ...trial, repetition };
        } else {
          const failure = errors.get(variant) ?? errors.get(storage);
          if (failure) throw failure;
          const { timings, ...metrics } = await measureRead({
            browser, baseUrl, hierarchyId: hierarchyIds.get(storage), responseFormat, storage, timeoutMs,
            readTiming: readTimingEnabled ?? readTiming,
          });
          trialRecord = {
            workload, variant, nodeCount, repetition, status: 'ok', metrics,
            ...(timings && { timings }),
            ...(readTimingEnabled !== undefined && { readTimingEnabled }),
            ...(readTimingRequested && { readTimingRequested }),
          };
        }
      } catch (error) {
        trialRecord = failedTrial(candidate, nodeCount, error);
      }
      await record(trialRecord);
    }
    return trials;
  } finally {
    if (hierarchyIds.size) {
      await db.hierarchy.deleteMany({ where: { id: { in: [...hierarchyIds.values()] } } });
    }
  }
}
