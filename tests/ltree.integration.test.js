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

test('ltree preserves punctuation and distinguishes repeated labels under different branches', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hierarchy-ltree-'));
  let server;
  let browser;
  let hierarchy;
  try {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Hierarchy').addRows([
      ['Level 1', 'Level 2', 'Level 3', 'Description'],
      ['Europe & UK', 'Same / label', 'Leaf (1)', 'First ✓'],
      ['US. East', 'Same / label', null, 'Second'],
    ]);
    const file = join(dir, 'fixture.xlsx');
    await workbook.xlsx.writeFile(file);
    hierarchy = await importWorkbook(file, 'ltree');

    server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
    const page = await browser.newPage();
    const graphqlUrl = `${url}/graphql`;
    const requests = [];
    page.on('request', request => {
      if (request.url() === graphqlUrl) requests.push(request);
    });
    const response = page.waitForResponse(response => response.url() === graphqlUrl);
    await page.goto(`${url}/?id=${hierarchy.id}&payload=path`);
    const { data, errors } = await (await response).json();
    assert.equal(errors, undefined);
    assert.deepEqual(data.hierarchy.paths.map(({ path, label, description, sortOrder }) =>
      [path, label, description, sortOrder]), [
      ['1', 'Europe & UK', null, 0],
      ['1.2', 'Same / label', null, 1],
      ['1.2.3', 'Leaf (1)', 'First ✓', 2],
      ['4', 'US. East', null, 3],
      ['4.5', 'Same / label', 'Second', 4],
    ]);
    await page.getByRole('button', { name: 'Expand Europe & UK' }).click();
    await page.getByRole('button', { name: 'Expand Same / label' }).click();
    await page.getByText('First ✓').waitFor();
    await page.getByRole('button', { name: 'Expand US. East' }).click();
    await page.getByText('Second').waitFor();
    assert.deepEqual(await page.locator('[data-hierarchy-row]').allTextContents(), [
      '−Europe & UK', '−Same / label', 'Leaf (1)First ✓', '−US. East', 'Same / labelSecond',
    ]);
    assert.equal(requests.length, 1);
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      if (hierarchy) await prisma.hierarchy.delete({ where: { id: hierarchy.id } });
    } finally {
      await prisma.$disconnect();
      await rm(dir, { recursive: true, force: true });
    }
  }
});
