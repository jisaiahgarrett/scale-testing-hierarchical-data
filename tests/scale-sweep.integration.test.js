import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '../src/server.js';
import { prisma, storageFormats } from '../src/storage.js';

const run = promisify(execFile);

test('benchmark command records every full-hierarchy read against an identical fixture', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const output = await mkdtemp(join(tmpdir(), 'hierarchy-sweep-test-'));
  const server = createApp().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const args = [
      'src/benchmark.js', '--max-nodes', '10', '--repetitions', '1', '--seed', '78',
      '--output-dir', output, '--url', `http://127.0.0.1:${server.address().port}`,
    ];
    await run(process.execPath, args);
    const { metadata, trials } = JSON.parse(await readFile(join(output, 'trials.json'), 'utf8'));
    const variants = [
      'adjacency/typed', 'adjacency/protobuf', 'protobuf/typed',
      'protobuf/protobuf', 'json/typed', 'json/protobuf',
    ];
    if (storageFormats.includes('ltree')) variants.push('ltree/path');
    assert.deepEqual(trials.map(trial => trial.variant).sort(), variants.sort());
    assert.equal(metadata.seed, 78);
    assert.equal(typeof metadata.browser.version, 'string');
    assert.equal(typeof metadata.database.version, 'string');
    for (const trial of trials) {
      assert.equal(trial.workload, 'read');
      assert.equal(trial.nodeCount, 10);
      assert.equal(trial.status, 'ok', trial.error);
      assert.ok(Number.isFinite(trial.metrics.firstRowsMs));
      assert.ok(trial.metrics.uncompressedBytes > 0);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    await prisma.$disconnect();
    await rm(output, { recursive: true, force: true });
  }
});
