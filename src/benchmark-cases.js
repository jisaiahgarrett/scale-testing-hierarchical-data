import { seededRandom } from './benchmark-fixture.js';
import { storageFormats } from './storage.js';

const responseFormats = {
  json: ['typed', 'protobuf', 'text'],
  ltree: ['path'],
};

export const readCases = storageFormats.flatMap(storage =>
  (responseFormats[storage] ?? ['typed', 'protobuf']).map(responseFormat => ({
    workload: 'read',
    variant: `${storage}/${responseFormat}`,
    storage,
    responseFormat,
  })),
);

export function trialSchedule({
  nodeCount, repetitions, seed, batch = 0, readTiming = false, compareReadTiming = false,
}, includeImports) {
  const cases = [...readCases];
  if (includeImports && !compareReadTiming) {
    for (const storage of storageFormats) cases.push({ workload: 'import', variant: storage, storage });
  }
  const random = seededRandom(seed ^ nodeCount ^ Math.imul(batch, 0x9E3779B9));
  const trials = Array.from({ length: repetitions }, (_, index) =>
    cases.map(candidate => ({ ...candidate, repetition: index + 1 })),
  ).flat();
  for (let index = trials.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [trials[index], trials[other]] = [trials[other], trials[index]];
  }
  if (!compareReadTiming) {
    return readTiming ? trials.map(trial =>
      trial.workload === 'read' ? { ...trial, readTimingRequested: true } : trial) : trials;
  }

  const orderByVariant = new Map(readCases.map(({ variant }) => [variant, random() < 0.5]));
  return trials.flatMap(trial => {
    const timedFirst = orderByVariant.get(trial.variant);
    orderByVariant.set(trial.variant, !timedFirst);
    return [timedFirst, !timedFirst].map(readTimingEnabled => ({ ...trial, readTimingEnabled }));
  });
}

export const memoryFailure = /out of memory|heap limit|allocation failed|\bENOMEM\b/i;

export function failedTrial({ workload, variant, repetition, readTimingEnabled, readTimingRequested }, nodeCount, error) {
  const message = error?.message ?? String(error);
  let status = 'error';
  if (error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT' ||
      error?.cause?.code === 'ETIMEDOUT' ||
      (error?.code === 'P2028' && /timeout|expired/i.test(message))) status = 'timeout';
  if (memoryFailure.test(message)) status = 'memory';
  return {
    workload, variant, nodeCount, repetition, status, error: message,
    ...(readTimingEnabled !== undefined && { readTimingEnabled }),
    ...(readTimingRequested && { readTimingRequested }),
  };
}
