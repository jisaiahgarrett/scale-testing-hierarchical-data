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

test('benchmark command records every full-hierarchy read and import against an identical fixture', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const output = await mkdtemp(join(tmpdir(), 'hierarchy-sweep-test-'));
  const server = createApp().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const args = [
      'src/benchmark.js', '--max-nodes', '10', '--repetitions', '1', '--seed', '78',
      '--refinement-sizes', '0', '--output-dir', output, '--url', `http://127.0.0.1:${server.address().port}`,
    ];
    await run(process.execPath, args);
    const { metadata, trials } = JSON.parse(await readFile(join(output, 'trials.json'), 'utf8'));
    const analysis = JSON.parse(await readFile(join(output, 'analysis.json'), 'utf8'));
    const report = await readFile(join(output, 'report.html'), 'utf8');
    assert.equal(metadata.refinementSizes, 0);
    assert.deepEqual(analysis.measurements, []);
    assert.match(report, /Time to first visible rows \(ms\)/);
    assert.match(report, /Total workbook import time \(ms\)/);
    const variants = [
      'adjacency/typed', 'adjacency/protobuf', 'protobuf/typed',
      'protobuf/protobuf', 'json/typed', 'json/protobuf', 'json/text',
    ];
    if (storageFormats.includes('ltree')) variants.push('ltree/path');
    const reads = trials.filter(trial => trial.workload === 'read');
    const imports = trials.filter(trial => trial.workload === 'import');
    assert.deepEqual(analysis.series.filter(series => series.metric === 'firstRowsMs')
      .map(series => series.variant).sort(), [...variants].sort());
    assert.deepEqual(analysis.series.filter(series => series.metric === 'totalImportMs')
      .map(series => series.variant).sort(), [...storageFormats].sort());
    assert.deepEqual(reads.map(trial => trial.variant).sort(), variants.sort());
    assert.deepEqual(imports.map(trial => trial.variant).sort(), [...storageFormats].sort());
    assert.equal(metadata.seed, 78);
    assert.equal(typeof metadata.browser.version, 'string');
    assert.equal(typeof metadata.database.version, 'string');
    for (const trial of trials) {
      assert.equal(trial.nodeCount, 10);
      assert.equal(trial.status, 'ok', trial.error);
    }
    for (const trial of reads) {
      assert.ok(Number.isFinite(trial.metrics.firstRowsMs));
      assert.ok(trial.metrics.uncompressedBytes > 0);
      assert.equal(trial.timings, undefined);
    }
    for (const trial of imports) {
      assert.ok(Number.isFinite(trial.metrics.totalImportMs));
      assert.ok(trial.metrics.databaseFootprintBytes > 0);
    }
    await run(process.execPath, [...args, '--read-timing']);
    const detailed = JSON.parse(await readFile(join(output, 'trials.json'), 'utf8'));
    assert.equal(detailed.metadata.readTiming, true);
    for (const trial of detailed.trials) {
      assert.equal(trial.status, 'ok', trial.error);
      if (trial.workload === 'import') {
        assert.equal(trial.timings, undefined);
        continue;
      }
      const baseline = reads.find(read => read.variant === trial.variant);
      assert.equal(trial.metrics.uncompressedBytes, baseline.metrics.uncompressedBytes);
      const { server, network, browser } = trial.timings;
      for (const stage of ['responseJsonParseMs', 'apolloResultProcessingMs', 'apolloCacheWriteMs', 'dataToFirstRowsMs']) {
        assert.ok(Number.isFinite(browser?.[stage]) && browser[stage] >= 0, `${trial.variant}: ${stage}`);
      }
      for (const stage of ['base64DecodeMs', 'protobufDecodeMs']) {
        if (trial.variant.endsWith('/protobuf')) {
          assert.ok(Number.isFinite(browser[stage]) && browser[stage] >= 0, `${trial.variant}: ${stage}`);
        } else {
          assert.equal(browser[stage], null);
        }
      }
      if (trial.variant === 'ltree/path') {
        assert.ok(Number.isFinite(browser.pathConversionMs) && browser.pathConversionMs >= 0);
      } else {
        assert.equal(browser.pathConversionMs, null);
      }
      for (const value of [server.postgresReadMs, server.graphqlMs, server.responseJsonSerializeMs,
        network.requestStartMs, network.responseStartMs, network.responseEndMs]) {
        assert.ok(Number.isFinite(value) && value >= 0, trial.variant);
      }
      assert.ok(network.requestStartMs <= network.responseStartMs);
      assert.ok(network.responseStartMs <= network.responseEndMs);
      if (trial.variant === 'protobuf/protobuf') {
        assert.equal(server.protobufEncodeMs, null);
        assert.equal(server.storageProtobufDecodeMs, null);
        assert.ok(Number.isFinite(server.base64EncodeMs));
      }
      if (trial.variant === 'json/text') {
        assert.equal(server.storageJsonParseMs, null);
        assert.equal(server.protobufEncodeMs, null);
        assert.ok(Number.isFinite(browser.storedJsonParseMs) && browser.storedJsonParseMs >= 0);
      } else {
        assert.equal(browser.storedJsonParseMs, null);
      }
      if (trial.variant === 'json/protobuf') {
        assert.ok(Number.isFinite(server.storageJsonParseMs));
        assert.ok(Number.isFinite(server.protobufEncodeMs));
      }
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    await prisma.$disconnect();
    await rm(output, { recursive: true, force: true });
  }
});
