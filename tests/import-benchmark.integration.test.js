import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import { storageFormats } from '../src/storage.js';

const run = promisify(execFile);

test('the import benchmark reports repeated phase timings and committed footprint for each storage format', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hierarchy-import-benchmark-'));
  try {
    const workbookPath = join(dir, 'fixture.xlsx');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Hierarchy').addRows([
      ['Level 1', 'Level 2', 'Description'],
      ['Root', 'Child A', 'First child'],
      ['Root', 'Child B', 'Second child'],
    ]);
    await workbook.xlsx.writeFile(workbookPath);
    const result = await run(process.execPath, ['src/import-benchmark.js', workbookPath, '--repetitions', '2']);
    assert.equal(result.stderr, '');
    const { trials, summaries } = JSON.parse(result.stdout);
    assert.equal(trials.length, storageFormats.length * 2);
    assert.equal(new Set(trials.map(trial => trial.hierarchyId)).size, trials.length);
    assert.deepEqual(summaries.map(summary => summary.variant).sort(), [...storageFormats].sort());

    for (const trial of trials) {
      assert.equal(trial.workload, 'import');
      assert.equal(trial.nodeCount, 3);
      assert.equal(trial.status, 'ok');
      const { totalImportMs, parseAndValidateMs, prepareMs, databaseWriteMs, databaseFootprintBytes } = trial.metrics;
      assert.ok([totalImportMs, parseAndValidateMs, prepareMs, databaseWriteMs].every(
        value => Number.isFinite(value) && value >= 0,
      ));
      assert.ok(Math.abs(totalImportMs - parseAndValidateMs - prepareMs - databaseWriteMs) < 0.01);
      assert.ok(Number.isSafeInteger(databaseFootprintBytes) && databaseFootprintBytes > 0);
    }
    for (const { variant, sampleCount, p75TotalImportMs } of summaries) {
      assert.equal(sampleCount, 2);
      assert.equal(p75TotalImportMs, Math.max(
        ...trials.filter(trial => trial.variant === variant).map(trial => trial.metrics.totalImportMs),
      ));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
