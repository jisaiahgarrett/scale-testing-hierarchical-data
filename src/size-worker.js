import { chromium } from 'playwright';
import { measureSize } from './benchmark-size.js';
import { measureImport } from './import-benchmark.js';
import { prisma } from './storage.js';

function send(message) {
  return new Promise((resolve, reject) => {
    process.send(message, error => error ? reject(error) : resolve());
  });
}

process.once('message', async options => {
  let browser;
  try {
    browser = await chromium.launch();
    await measureSize({
      ...options,
      browser,
      measureImport,
      onTrial: record => send({ type: 'trial', record }),
      onCommit: id => send({ type: 'commit', id }),
    });
  } catch (error) {
    process.exitCode = 1;
    console.error(error?.stack ?? error);
  } finally {
    try {
      await browser?.close();
      await prisma.$disconnect();
    } catch (error) {
      process.exitCode = 1;
      console.error(error?.stack ?? error);
    } finally {
      process.disconnect();
    }
  }
});
