import { pathToFileURL } from 'node:url';
import { readWorkbook } from './workbook.js';
import { prisma, prepareHierarchy, writeHierarchy } from './storage.js';

export async function importWorkbook(path, storage = 'adjacency') {
  const nodes = await readWorkbook(path);
  const prepared = prepareHierarchy(nodes, storage);
  return writeHierarchy(prepared);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [path, storage] = process.argv.slice(2);
    if (!path) throw new Error('Usage: npm run import -- <workbook.xlsx> [storage]');
    console.log(JSON.stringify(await importWorkbook(path, storage)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
