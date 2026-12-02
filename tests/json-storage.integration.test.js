import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import { createApp } from '../src/server.js';
import { prisma } from '../src/storage.js';

const run = promisify(execFile);

test('JSON text and adjacency imports return the same ordered nodes through GraphQL', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hierarchy-json-'));
  const importedIds = [];
  let server;
  try {
    const fixture = join(dir, 'fixture.xlsx');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Hierarchy').addRows([
      ['Level 1', 'Level 2', 'Description'],
      ['Root A', 'Shared', 'First child'],
      ['Root B', 'Shared', 'Second child'],
    ]);
    await workbook.xlsx.writeFile(fixture);
    server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/graphql`;
    const results = [];
    for (const storage of ['adjacency', 'json']) {
      const result = await run(process.execPath, ['src/import.js', fixture, storage]);
      const { id } = JSON.parse(result.stdout);
      importedIds.push(id);
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: 'query ($id: ID!) { hierarchy(id: $id) { nodeCount storage nodes { id parentId label description sortOrder } } }',
          variables: { id },
        }),
      });
      assert.equal(response.status, 200);
      const { data, errors } = await response.json();
      assert.equal(errors, undefined);
      assert.equal(data.hierarchy.storage, storage);
      results.push({ nodeCount: data.hierarchy.nodeCount, nodes: data.hierarchy.nodes });
    }
    const fastResponse = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Benchmark-Read-Timing': '1' },
      body: JSON.stringify({
        query: 'query ($id: ID!) { hierarchy(id: $id) { jsonText } }',
        variables: { id: importedIds[1] },
      }),
    });
    assert.equal(fastResponse.status, 200);
    const { data: fastData, errors: fastErrors } = await fastResponse.json();
    assert.equal(fastErrors, undefined);
    assert.equal(fastData.hierarchy.jsonText, JSON.stringify(results[1].nodes));
    assert.match(fastResponse.headers.get('server-timing'), /postgresReadMs;dur=/);
    assert.doesNotMatch(fastResponse.headers.get('server-timing'), /storageJsonParseMs|protobufEncodeMs/);
    assert.deepEqual(results[1], results[0]);
    assert.deepEqual(results[1], {
      nodeCount: 4,
      nodes: [
        { id: 1, parentId: null, label: 'Root A', description: null, sortOrder: 0 },
        { id: 2, parentId: 1, label: 'Shared', description: 'First child', sortOrder: 1 },
        { id: 3, parentId: null, label: 'Root B', description: null, sortOrder: 2 },
        { id: 4, parentId: 3, label: 'Shared', description: 'Second child', sortOrder: 3 },
      ],
    });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      await prisma.hierarchy.deleteMany({ where: { id: { in: importedIds } } });
    } finally {
      await prisma.$disconnect();
      await rm(dir, { recursive: true, force: true });
    }
  }
});
