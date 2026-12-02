import ExcelJS from 'exceljs';

function readHeaders(row) {
  const levels = new Map();
  let descriptionColumn;
  row.eachCell((cell, column) => {
    const header = cell.text.trim().toLowerCase();
    if (header === 'description') {
      if (descriptionColumn) throw new Error('Duplicate description column');
      descriptionColumn = column;
    }
    const level = /^level\s*(\d+|one|two|three|four|five)$/.exec(header)?.[1];
    if (level === undefined) return;
    const number = ['one', 'two', 'three', 'four', 'five'].indexOf(level) + 1 || Number(level);
    if (!Number.isSafeInteger(number) || number < 1 || levels.has(number)) {
      throw new Error(`Invalid or duplicate level header: ${header}`);
    }
    levels.set(number, column);
  });
  const levelColumns = Array.from({ length: levels.size }, (_, index) => levels.get(index + 1));
  if (!descriptionColumn || !levelColumns.length || levelColumns.includes(undefined)) {
    throw new Error('Expected consecutive level columns and a description column');
  }
  return { levelColumns, descriptionColumn };
}

export async function readWorkbook(path) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new Error('Workbook must contain a worksheet');
  const { levelColumns, descriptionColumn } = readHeaders(worksheet.getRow(1));
  const nodes = [];
  const childrenByParent = new Map();

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const labels = levelColumns.map(column => row.getCell(column).text.trim());
    const description = row.getCell(descriptionColumn).text.trim();
    if (!description || !labels[0]) throw new Error(`Row ${rowNumber} requires a path and description`);
    const firstBlank = labels.indexOf('');
    const pathLength = firstBlank === -1 ? labels.length : firstBlank;
    if (labels.slice(pathLength).some(Boolean)) throw new Error(`Gap in path on row ${rowNumber}`);

    let parentId = null;
    let node;
    for (const label of labels.slice(0, pathLength)) {
      if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, new Map());
      const siblings = childrenByParent.get(parentId);
      node = siblings.get(label);
      if (!node) {
        node = { id: nodes.length + 1, parentId, label, description: null, sortOrder: nodes.length };
        siblings.set(label, node);
        nodes.push(node);
      }
      parentId = node.id;
    }
    if (node.description !== null && node.description !== description) {
      throw new Error(`Conflicting descriptions for path on row ${rowNumber}`);
    }
    node.description = description;
  });
  if (!nodes.length) throw new Error('Workbook must contain at least one hierarchy row');
  return nodes;
}
