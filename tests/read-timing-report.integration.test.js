import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { readCases } from '../src/benchmark-cases.js';
import { createApp } from '../src/server.js';
import { prisma } from '../src/storage.js';

const run = promisify(execFile);

test('compares adjacent timed and control reads at exactly the selected node count', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const output = await mkdtemp(join(tmpdir(), 'hierarchy-timing-test-'));
  const app = createApp();
  const optedIn = [];
  const server = createServer((request, response) => {
    if (request.headers['x-benchmark-read-timing'] === '1') {
      optedIn.push([request.method, request.url]);
    }
    app(request, response);
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await run(process.execPath, [
      'src/benchmark.js', '--compare-read-timing', '--timing-node-count', '11',
      '--repetitions', '2', '--seed', '78', '--output-dir', output,
      '--url', `http://127.0.0.1:${server.address().port}`,
    ]);
    const { metadata, trials } = JSON.parse(await readFile(join(output, 'trials.json'), 'utf8'));
    const analysis = JSON.parse(await readFile(join(output, 'analysis.json'), 'utf8'));
    assert.equal(metadata.compareReadTiming, true);
    assert.equal(metadata.timingNodeCount, 11);
    assert.deepEqual(analysis.measurements, []);
    assert.equal(trials.length, readCases.length * 4);
    assert.deepEqual(optedIn, Array.from({ length: readCases.length * 2 }, () => ['POST', '/graphql']));
    const orderByVariant = new Map();
    for (let index = 0; index < trials.length; index += 2) {
      const [first, second] = trials.slice(index, index + 2);
      for (const trial of [first, second]) {
        assert.equal(trial.status, 'ok', trial.error);
        assert.equal(trial.nodeCount, 11);
        assert.equal(trial.workload, 'read');
        assert.equal(Boolean(trial.timings), trial.readTimingEnabled);
        if (trial.timings) assert.deepEqual(trial.timings.missingStages, []);
      }
      assert.equal(first.variant, second.variant);
      assert.equal(first.repetition, second.repetition);
      assert.notEqual(first.readTimingEnabled, second.readTimingEnabled);
      assert.equal(first.metrics.uncompressedBytes, second.metrics.uncompressedBytes);
      if (orderByVariant.has(first.variant)) {
        assert.notEqual(first.readTimingEnabled, orderByVariant.get(first.variant));
      }
      orderByVariant.set(first.variant, first.readTimingEnabled);
    }
    assert.deepEqual(analysis.firstRowsComparison.nodeCounts, [11]);
    assert.equal(analysis.readTiming[0].variants.length, readCases.length);
    for (const entry of analysis.readTiming[0].variants) {
      assert.equal(entry.overhead.delta.count, 2);
    }
    assert.match(await readFile(join(output, 'report.html'), 'utf8'), /Instrumentation overhead at p75/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await prisma.$disconnect();
    await rm(output, { recursive: true, force: true });
  }
});
