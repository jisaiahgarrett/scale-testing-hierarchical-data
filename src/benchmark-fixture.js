import ExcelJS from 'exceljs';

const branchingFactor = 4;
const maxDepth = 5;
const words = [
  'account', 'application', 'branch', 'category', 'component', 'configuration',
  'control', 'entry', 'group', 'item', 'management', 'network', 'object',
  'operation', 'policy', 'process', 'reference', 'record', 'section', 'service',
  'source', 'structure', 'system', 'unit',
];

// Mulberry32 produces repeatable descriptions and trial order from a 32-bit seed.
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export async function writeFixture({ path, nodeCount, seed }) {
  if (!Number.isSafeInteger(nodeCount) || nodeCount < 1) {
    throw new Error('Fixture node count must be a positive integer');
  }
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: path,
    created: new Date(0),
    modified: new Date(0),
  });
  const worksheet = workbook.addWorksheet('Hierarchy');
  worksheet.addRow([
    ...Array.from({ length: maxDepth }, (_, index) => `Level ${index + 1}`),
    'Description',
  ]).commit();
  const random = seededRandom(seed);
  let remaining = nodeCount;

  function addNode(prefix, sibling) {
    const labels = [...prefix, prefix.length ? `Item ${sibling}` : `Group ${sibling}`];
    remaining--;
    const canHaveChildren = labels.length < maxDepth && remaining > 0;
    // Some parents are implied by their descendants to exercise the optional description.
    if (!canHaveChildren || sibling % 2 === 0) {
      const wordCount = 6 + Math.floor(random() * 9);
      const description = Array.from({ length: wordCount }, () =>
        words[Math.floor(random() * words.length)],
      ).join(' ');
      worksheet.addRow([
        ...labels,
        ...Array(maxDepth - labels.length).fill(''),
        description,
      ]).commit();
    }
    if (canHaveChildren) {
      for (let child = 1; child <= branchingFactor && remaining > 0; child++) {
        addNode(labels, child);
      }
    }
  }

  for (let root = 1; remaining > 0; root++) addNode([], root);
  worksheet.commit();
  await workbook.commit();
}
