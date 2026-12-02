import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();
export const storageFormats = ['adjacency', 'json'];

export function prepareHierarchy(nodes, storage = 'adjacency') {
  if (!storageFormats.includes(storage)) throw new Error(`Unsupported storage format: ${storage}`);
  if (storage === 'json') {
    return { jsonText: JSON.stringify(nodes), storage, nodeCount: nodes.length };
  }
  return { nodes, storage, nodeCount: nodes.length };
}

export function writeHierarchy({ nodes, jsonText, storage, nodeCount }, db = prisma) {
  if (storage === 'json') {
    return db.hierarchy.create({
      data: { storage, nodeCount, json: { create: { payload: jsonText } } },
    });
  }
  return db.$transaction(async tx => {
    const hierarchy = await tx.hierarchy.create({ data: { storage, nodeCount } });
    for (let offset = 0; offset < nodes.length; offset += 5000) {
      const batch = nodes.slice(offset, offset + 5000);
      await tx.adjacencyNode.createMany({
        data: batch.map(node => ({ ...node, hierarchyId: hierarchy.id })),
      });
    }
    return hierarchy;
  }, { timeout: 120_000 });
}

export function readHierarchy(id, db = prisma) {
  return db.hierarchy.findUnique({ where: { id } });
}

export async function readNodes(hierarchy, db = prisma) {
  if (hierarchy.storage === 'json') {
    const { payload } = await db.jsonHierarchy.findUniqueOrThrow({
      where: { hierarchyId: hierarchy.id },
      select: { payload: true },
    });
    return JSON.parse(payload);
  }
  return db.adjacencyNode.findMany({
    where: { hierarchyId: hierarchy.id },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, parentId: true, label: true, description: true, sortOrder: true },
  });
}
