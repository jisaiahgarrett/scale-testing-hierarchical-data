import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright';
import { createApp } from '../src/server.js';
import { prisma } from '../src/storage.js';

const run = promisify(execFile);

test('imported adjacency hierarchy opens and expands without another request', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hierarchy-integration-'));
  let server;
  let browser;
  let id;
  try {
    const fixture = join(dir, 'fixture.xlsx');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Hierarchy').addRows([
      ['Level 1', 'Level 2', 'Description'],
      ['Root A', 'Shared', 'First child'],
      ['Root B', 'Shared', 'Second child'],
    ]);
    await workbook.xlsx.writeFile(fixture);
    const result = await run(process.execPath, ['src/import.js', fixture, 'adjacency']);
    ({ id } = JSON.parse(result.stdout));
    server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
    const page = await browser.newPage();
    const reads = [];
    page.on('request', request => {
      if (request.url() === `${url}/graphql`) reads.push(request);
    });
    await page.goto(`${url}/?id=${id}`);
    await page.getByRole('button', { name: 'Expand Root A' }).click();
    await page.getByText('First child').waitFor();
    assert.deepEqual(await page.locator('[data-hierarchy-row]').allTextContents(), [
      '−Root A', 'SharedFirst child', '+Root B',
    ]);
    assert.equal(reads.length, 1);
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      if (id) await prisma.hierarchy.delete({ where: { id } });
    } finally {
      await prisma.$disconnect();
      await rm(dir, { recursive: true, force: true });
    }
  }
});
