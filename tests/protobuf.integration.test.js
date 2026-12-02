import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright';
import { importWorkbook } from '../src/import.js';
import { createApp } from '../src/server.js';
import { prisma } from '../src/storage.js';

test('adjacency and Protobuf imports display equivalent hierarchies through GraphQL', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hierarchy-protobuf-'));
  const imported = [];
  let server;
  let browser;
  try {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Hierarchy').addRows([
      ['Level 1', 'Level 2', 'Description'],
      ['Root', 'Shared', 'Description ✓'],
    ]);
    const file = join(dir, 'fixture.xlsx');
    await workbook.xlsx.writeFile(file);
    imported.push(await importWorkbook(file));
    imported.push(await importWorkbook(file, 'protobuf'));

    server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
    for (const { id } of imported) {
      for (const payload of ['typed', 'protobuf']) {
        const page = await browser.newPage();
        try {
          const read = page.waitForResponse(response => response.url() === `${url}/graphql`);
          await page.goto(`${url}/?id=${id}&payload=${payload}`);
          const { data, errors } = await (await read).json();
          assert.equal(errors, undefined);
          assert.equal(data.hierarchy.nodeCount, 2);
          if (payload === 'protobuf') assert.match(data.hierarchy.protobuf, /^[A-Za-z0-9+/]+=*$/);
          else assert.deepEqual(data.hierarchy.nodes.map(({ parentId, description }) => [parentId, description]), [
            [null, null], [1, 'Description ✓'],
          ]);
          await page.getByRole('button', { name: 'Expand Root' }).click();
          await page.getByText('Description ✓').waitFor();
          assert.deepEqual(await page.locator('[data-hierarchy-row]').allTextContents(), [
            '−Root', 'SharedDescription ✓',
          ]);
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      await prisma.hierarchy.deleteMany({ where: { id: { in: imported.map(({ id }) => id) } } });
    } finally {
      await prisma.$disconnect();
      await rm(dir, { recursive: true, force: true });
    }
  }
});
