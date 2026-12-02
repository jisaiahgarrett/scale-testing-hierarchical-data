import { nearestRankP75 } from './percentiles.js';

function summarize(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return { p75: nearestRankP75(sorted), count: sorted.length };
}

function summarizeVariant(variant, trials) {
  const stages = {};
  const pairs = new Map();
  const missingStages = new Map();
  const timedRows = [];
  for (const trial of trials) {
    const firstRows = trial.status === 'ok' ? trial.metrics?.firstRowsMs : null;
    if (trial.readTimingEnabled !== undefined) {
      if (!pairs.has(trial.repetition)) pairs.set(trial.repetition, {});
      pairs.get(trial.repetition)[trial.readTimingEnabled ? 'timed' : 'control'] = firstRows;
    }
    if (!trial.timings || trial.status !== 'ok') continue;
    timedRows.push(firstRows);
    for (const stage of trial.timings.missingStages ?? []) {
      missingStages.set(stage, (missingStages.get(stage) ?? 0) + 1);
    }
    for (const group of ['server', 'network', 'browser']) {
      const values = trial.timings[group];
      if (!values) continue;
      stages[group] ??= {};
      for (const [stage, value] of Object.entries(values)) {
        (stages[group][stage] ??= []).push(value);
      }
    }
  }
  for (const values of Object.values(stages)) {
    for (const [stage, samples] of Object.entries(values)) values[stage] = summarize(samples);
  }
  const overhead = pairs.size ? {
    control: summarize([...pairs.values()].map(pair => pair.control)),
    timed: summarize([...pairs.values()].map(pair => pair.timed)),
    delta: summarize([...pairs.values()].map(({ control, timed }) =>
      Number.isFinite(control) && Number.isFinite(timed) ? timed - control : null)),
  } : undefined;
  return {
    variant, firstRows: summarize(timedRows), stages,
    ...(overhead && { overhead }),
    ...(missingStages.size && { missingStages: Object.fromEntries(missingStages) }),
  };
}

export function analyzeReadTiming(trials) {
  const sizes = new Set(trials.filter(trial =>
    trial.workload === 'read' && (trial.timings || trial.readTimingRequested || trial.readTimingEnabled !== undefined))
    .map(trial => trial.nodeCount));
  const trialsBySize = new Map();
  for (const trial of trials) {
    if (trial.workload !== 'read' || !sizes.has(trial.nodeCount)) continue;
    if (!trialsBySize.has(trial.nodeCount)) trialsBySize.set(trial.nodeCount, new Map());
    const byVariant = trialsBySize.get(trial.nodeCount);
    if (!byVariant.has(trial.variant)) byVariant.set(trial.variant, []);
    byVariant.get(trial.variant).push(trial);
  }
  return [...trialsBySize.entries()].sort(([a], [b]) => a - b).map(([nodeCount, variants]) => ({
    nodeCount,
    variants: [...variants.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([variant, observations]) => summarizeVariant(variant, observations)),
  }));
}
