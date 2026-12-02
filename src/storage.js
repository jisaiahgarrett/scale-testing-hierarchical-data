import { PrismaClient } from '@prisma/client';
import { decodeNodes, encodeNodes } from './protobuf.js';

export const prisma = new PrismaClient();
export const storageFormats = ['adjacency', 'protobuf', 'json'];

export function prepareHierarchy(nodes, storage = 'adjacency') {
  if (!storageFormats.includes(storage)) throw new Error(`Unsupported storage format: ${storage}`);
  const nodeCount = nodes.length;
  if (storage === 'protobuf') return { payload: encodeNodes(nodes), storage, nodeCount };
  if (storage === 'json') return { payload: JSON.stringify(nodes), storage, nodeCount };
  return { nodes, storage, nodeCount };
}

export function writeHierarchy({ nodes, payload, storage, nodeCount }, db = prisma) {
  if (storage === 'json' || storage === 'protobuf') {
    return db.hierarchy.create({
      data: { storage, nodeCount, [storage]: { create: { payload } } },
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
  if (hierarchy.storage === 'protobuf') return decodeNodes(await readProtobuf(hierarchy, db));
  return db.adjacencyNode.findMany({
    where: { hierarchyId: hierarchy.id },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, parentId: true, label: true, description: true, sortOrder: true },
  });
}

export async function readProtobuf(hierarchy, db = prisma) {
  if (hierarchy.storage === 'protobuf') {
    const { payload } = await db.protobufHierarchy.findUniqueOrThrow({
      where: { hierarchyId: hierarchy.id },
      select: { payload: true },
    });
    return payload;
  }
  return encodeNodes(await readNodes(hierarchy, db));
}
