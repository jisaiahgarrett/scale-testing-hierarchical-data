import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeTrials, renderReport, runRefinement, suggestMeasurements } from '../src/analysis.mjs';

function observations(size, variant, score, count = 20) {
  return Array.from({ length: count }, () => ({
    workload: 'read',
    variant,
    nodeCount: size,
    status: 'ok',
    metrics: { firstRowsMs: score, lcpMs: score + 5 },
  }));
}

test('resolves multiple ranking reversals and suggests their midpoint sizes', () => {
  const analysis = analyzeTrials([
    ...observations(10, 'A', 10), ...observations(10, 'B', 20),
    ...observations(100, 'A', 90), ...observations(100, 'B', 50),
    ...observations(1000, 'A', 500), ...observations(1000, 'B', 900),
  ]);
  assert.deepEqual(analysis.crossovers.map(({ lower, upper, status }) => [lower, upper, status]), [
    [10, 100, 'bracketed'],
    [100, 1000, 'bracketed'],
  ]);
  assert.deepEqual(suggestMeasurements(analysis), [
    { nodeCount: 55, reason: 'refine' },
    { nodeCount: 550, reason: 'refine' },
  ]);
});

test('preserves unresolved rankings, failures, and supporting chart series', () => {
  const failure = {
    workload: 'read', variant: 'B', nodeCount: 100, status: 'timeout', error: '<run expired>',
  };
  const analysis = analyzeTrials([
    ...observations(10, 'A', 10), ...observations(10, 'B', 20),
    ...observations(100, 'A', 40), failure,
    ...observations(1000, 'A', 500), ...observations(1000, 'B', 300),
  ]);
  assert.deepEqual(analysis.crossovers.map(({ lower, upper, status }) => [lower, upper, status]), [
    [10, 1000, 'unresolved'],
  ]);
  assert.deepEqual(suggestMeasurements(analysis), [{ nodeCount: 100, reason: 'resample' }]);
  assert.deepEqual(analysis.failures, [failure]);
  const report = renderReport(analysis);
  assert.match(report, /firstRowsMs/);
  assert.match(report, /lcpMs/);
  assert.match(report, /Time to first visible rows \(ms\)/);
  assert.match(report, /class="crossover-band"/);
  assert.match(report, /unresolved/);
  assert.match(report, /&lt;run expired&gt;/);
  assert.doesNotMatch(report, /<run expired>/);
});

test('does not treat a tied or missing ranking as a proven reversal', () => {
  const analysis = analyzeTrials([
    ...observations(10, 'A', 10), ...observations(10, 'B', 20),
    ...observations(100, 'A', 40), ...observations(100, 'B', 40),
    ...observations(1000, 'A', 500), ...observations(1000, 'B', 900),
  ]);
  assert.equal(analysis.crossovers.length, 0);
  assert.equal(analysis.comparisons[0].rankings[1].winner, null);
});

test('keeps read and import pairs separate and bounds additional work', () => {
  function imports(size, variant, score) {
    return observations(size, variant, score).map(entry => ({
      ...entry, workload: 'import', metrics: { totalImportMs: score },
    }));
  }
  const analysis = analyzeTrials([
    ...observations(10, 'A', 5, 1), ...observations(10, 'B', 20, 1),
    ...imports(100, 'A', 1), ...imports(100, 'B', 10),
    ...imports(110, 'A', 10), ...imports(110, 'B', 1),
  ]);
  assert.equal(analysis.comparisons.length, 2);
  assert.equal(analysis.crossovers[0].metric, 'totalImportMs');
  assert.deepEqual(suggestMeasurements(analysis, { maxSizes: 1 }), [{ nodeCount: 105, reason: 'refine' }]);
  assert.deepEqual(suggestMeasurements(analysis, { minWidth: 10, maxTrialsPerSize: 1 }), []);
});

test('measures suggested sizes and narrows a bracket within the request budget', async () => {
  const initial = [
    ...observations(10, 'A', 10), ...observations(10, 'B', 20),
    ...observations(100, 'A', 90), ...observations(100, 'B', 50),
  ];
  const requested = [];
  const result = await runRefinement(initial, async request => {
    requested.push(request);
    return [
      ...observations(request.nodeCount, 'A', 60),
      ...observations(request.nodeCount, 'B', 40),
    ];
  }, { maxSizes: 2 });
  assert.deepEqual(requested, [
    { nodeCount: 55, reason: 'refine' },
    { nodeCount: 32, reason: 'refine' },
  ]);
  assert.deepEqual(result.measurements, requested);
  assert.equal(result.trials.length, 160);
  assert.equal(initial.length, 80);
  assert.deepEqual(result.analysis.crossovers.map(({ lower, upper }) => [lower, upper]), [[10, 32]]);
});

test('compares first visible rows across every tested read variant with a color scale per node count', () => {
  const analysis = analyzeTrials([
    ...observations(10, 'adjacency/typed', 10, 1),
    ...observations(10, 'adjacency/typed', 20, 1),
    ...observations(10, 'protobuf/protobuf', 30, 1),
    ...observations(1_000, 'adjacency/typed', 200, 1),
    ...observations(1_000, 'protobuf/protobuf', 200, 1),
    { workload: 'read', variant: 'ltree/path', nodeCount: 10, status: 'timeout' },
    { workload: 'read', variant: 'ltree/path', nodeCount: 5_000, status: 'timeout' },
  ]);
  const report = renderReport(analysis);
  const table = report.match(/<table[^>]*class="first-rows-comparison"[^>]*>[\s\S]*?<\/table>/)?.[0];
  assert.ok(table, 'first visible rows table is present');
  assert.match(table, /<caption>.*p75.*\(ms\)<\/caption>/);
  assert.match(table, /<th scope="col">10<\/th>.*<th scope="col">1,000<\/th>.*<th scope="col">5,000<\/th>/);
  assert.match(table, /scope="row">adjacency\/typed<\/th><td style="background-color:hsl\(120 .*?\)">20<\/td><td>200<\/td>/);
  assert.match(table, /scope="row">protobuf\/protobuf<\/th><td style="background-color:hsl\(0 .*?\)">30<\/td><td>200<\/td>/);
  assert.match(table, /scope="row">ltree\/path<\/th>(?:<td>—<\/td>){3}/);
});

test('reports independent stage p75 and sample counts and preserves paired overhead', () => {
  const trial = (repetition, readTimingEnabled, firstRowsMs, postgresReadMs) => ({
    workload: 'read', variant: 'protobuf/protobuf', nodeCount: 10_000, repetition, readTimingEnabled,
    metrics: { firstRowsMs }, status: 'ok',
    ...(readTimingEnabled && { timings: { server: { postgresReadMs, graphqlMs: 30, protobufEncodeMs: null } } }),
  });
  const analysis = analyzeTrials([
    trial(1, true, 90, 1), trial(1, false, 100),
    trial(2, false, 200), trial(2, true, 220, 4),
    trial(3, true, 175, null),
  ]);
  assert.deepEqual(analysis.firstRowsComparison.readVariants, [
    { variant: 'protobuf/protobuf', firstRowsMs: [200] },
  ]);
  assert.deepEqual(analysis.readTiming[0].variants[0].stages.server.postgresReadMs, { p75: 4, count: 2 });
  assert.deepEqual(analysis.readTiming[0].variants[0].stages.server.protobufEncodeMs, { p75: null, count: 0 });
  assert.deepEqual(analysis.readTiming[0].variants[0].overhead, {
    control: { p75: 200, count: 2 }, timed: { p75: 220, count: 3 }, delta: { p75: 20, count: 2 },
  });
  const report = renderReport(analysis, { timingNodeCount: 10_000 });
  assert.match(report, /Read timing breakdown/);
  assert.match(report, /<details open><summary>10,000 nodes<\/summary>/);
  assert.match(report, /PostgreSQL reads.*4.*n=2/);
  assert.match(report, /Timed minus control/);
  assert.match(report, /Control p75 only/);
});

test('keeps failed timing sizes, identifies paired failures, and shows missing observations', () => {
  const base = { workload: 'read', variant: 'protobuf/protobuf', repetition: 1 };
  const analysis = analyzeTrials([
    { ...base, nodeCount: 10, status: 'timeout', readTimingRequested: true },
    { ...base, nodeCount: 100, status: 'error', readTimingEnabled: false },
    { ...base, nodeCount: 100, status: 'ok', readTimingEnabled: true, metrics: { firstRowsMs: 50 },
      timings: { browser: { responseJsonParseMs: null }, missingStages: ['browser.responseJsonParseMs'] } },
  ]);
  const report = renderReport(analysis);
  assert.match(report, /<summary>10 nodes<\/summary>/);
  assert.match(report, /protobuf\/protobuf.*Control.*error/);
  assert.match(report, /Missing expected stage observations/);
  assert.match(report, /browser.responseJsonParseMs/);
});
