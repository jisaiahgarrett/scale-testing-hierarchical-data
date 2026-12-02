import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { writeFixture } from '../src/benchmark-fixture.js';
import { readWorkbook } from '../src/workbook.js';

test('seeded benchmark workbooks import to an exact count with at most five levels', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hierarchy-fixture-test-'));
  try {
    const workbooks = [
      { file: 'first.xlsx', seed: 18, nodeCount: 367 },
      { file: 'repeat.xlsx', seed: 18, nodeCount: 367 },
      { file: 'other.xlsx', seed: 83, nodeCount: 367 },
      { file: 'small.xlsx', seed: 18, nodeCount: 10 },
    ];
    const records = [];
    for (const { file, seed, nodeCount } of workbooks) {
      const path = join(directory, file);
      await writeFixture({ path, nodeCount, seed });
      const nodes = await readWorkbook(path);
      assert.equal(nodes.length, nodeCount);
      const depth = new Map([[null, 0]]);
      for (const { id, parentId } of nodes) depth.set(id, depth.get(parentId) + 1);
      assert.ok(Math.max(...depth.values()) <= 5);
      records.push(nodes);
    }
    assert.deepEqual(records[0], records[1]);
    assert.notDeepEqual(records[0], records[2]);
    assert.ok(records[0].some(node => node.description === null));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
