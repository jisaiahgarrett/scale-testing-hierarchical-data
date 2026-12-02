import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright';
import { importWorkbook } from '../src/import.js';
import { measureRead, warmRead } from '../src/read-benchmark.js';
import { createApp } from '../src/server.js';
import { prisma } from '../src/storage.js';

test('a warmed Chromium read reports browser and GraphQL response measurements', {
  skip: !process.env.DATABASE_URL && 'Requires a configured PostgreSQL test database',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hierarchy-read-'));
  let hierarchyId;
  let server;
  let browser;
  const graphqlRequests = [];
  try {
    const path = join(dir, 'fixture.xlsx');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Hierarchy').addRows([
      ['Level 1', 'Level 2', 'Description'],
      ['Root', 'Child', 'Child description. '.repeat(100)],
    ]);
    await workbook.xlsx.writeFile(path);
    ({ id: hierarchyId } = await importWorkbook(path, 'adjacency'));

    const app = createApp();
    server = app.listen(0, '127.0.0.1');
    server.on('request', request => {
      if (request.url === '/graphql') graphqlRequests.push(request.method);
    });
    await once(server, 'listening');
    browser = await chromium.launch();
    const options = {
      browser,
      hierarchyId,
      baseUrl: `http://127.0.0.1:${server.address().port}`,
    };

    await warmRead(options);
    const metrics = await measureRead(options);
    assert.deepEqual(graphqlRequests, ['POST', 'POST']);
    assert.ok(Number.isFinite(metrics.firstRowsMs) && metrics.firstRowsMs >= 0);
    assert.ok(Number.isFinite(metrics.lcpMs) && metrics.lcpMs >= 0);
    assert.ok(Number.isFinite(metrics.cls) && metrics.cls >= 0);
    assert.ok(metrics.inpMs === null || (Number.isFinite(metrics.inpMs) && metrics.inpMs >= 0));
    assert.ok(metrics.transferredBytes > 0);
    assert.ok(metrics.compressedBytes > 0);
    assert.ok(metrics.uncompressedBytes > metrics.compressedBytes);

    const observations = [];
    for (const readTiming of [false, true]) {
      const context = await browser.newContext();
      try {
        if (readTiming) {
          await context.addInitScript(() => { globalThis.hierarchyReadTimingEnabled = true; });
        }
        const page = await context.newPage();
        const query = page.waitForResponse(response => response.url() === `${options.baseUrl}/graphql`);
        await page.goto(`${options.baseUrl}/?id=${hierarchyId}&payload=protobuf`);
        await page.getByRole('button', { name: 'Expand Root' }).click();
        const rows = page.locator('[data-hierarchy-row]');
        await rows.nth(1).waitFor();
        observations.push({
          data: await (await query).json(),
          rows: await rows.allTextContents(),
        });
      } finally {
        await context.close();
      }
    }
    assert.deepEqual(observations[1], observations[0]);
    assert.equal(graphqlRequests.length, 4);
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      if (hierarchyId) await prisma.hierarchy.delete({ where: { id: hierarchyId } });
    } finally {
      await prisma.$disconnect();
      await rm(dir, { recursive: true, force: true });
    }
  }
});
