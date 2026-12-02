import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { readWorkbook } from '../src/workbook.js';

async function workbook(t, rows) {
  const dir = await mkdtemp(join(tmpdir(), 'hierarchy-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Hierarchy').addRows(rows);
  const file = join(dir, 'fixture.xlsx');
  await book.xlsx.writeFile(file);
  return file;
}

test('workbook paths identify nodes and descriptions belong to the deepest node', async t => {
  const file = await workbook(t, [
    ['Level 1', 'Level 2', 'Level 3', 'Description'],
    ['A', 'Shared', null, 'First'],
    ['B', 'Shared', null, 'Second'],
    ['A', null, null, 'Root A'],
  ]);
  assert.deepEqual(await readWorkbook(file), [
    { id: 1, parentId: null, label: 'A', description: 'Root A', sortOrder: 0 },
    { id: 2, parentId: 1, label: 'Shared', description: 'First', sortOrder: 1 },
    { id: 3, parentId: null, label: 'B', description: null, sortOrder: 2 },
    { id: 4, parentId: 3, label: 'Shared', description: 'Second', sortOrder: 3 },
  ]);
});

test('workbook rejects gaps and conflicting descriptions', async t => {
  const headers = ['Level 1', 'Level 2', 'Level 3', 'Description'];
  const gap = await workbook(t, [headers, ['A', null, 'C', 'Gap']]);
  const conflict = await workbook(t, [headers, ['A', null, null, 'One'], ['A', null, null, 'Two']]);
  await assert.rejects(readWorkbook(gap), /gap/i);
  await assert.rejects(readWorkbook(conflict), /conflict/i);
});
