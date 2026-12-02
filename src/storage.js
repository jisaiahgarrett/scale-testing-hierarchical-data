import { PrismaClient } from '@prisma/client';
import { timedStage } from './read-timing.js';
import { decodeNodes, encodeNodes } from './protobuf.js';
import { fromPathRecords, toPathRecords } from './paths.js';
import { readLtreePaths, writeLtreeHierarchy } from './ltree-storage.js';

export const prisma = new PrismaClient();
export const storageFormats = ['adjacency', 'protobuf', 'json', 'ltree'];

export function prepareHierarchy(nodes, storage = 'adjacency') {
  if (!storageFormats.includes(storage)) throw new Error(`Unsupported storage format: ${storage}`);
  const nodeCount = nodes.length;
  if (storage === 'ltree') return { paths: toPathRecords(nodes), storage, nodeCount };
  if (storage === 'protobuf') return { payload: encodeNodes(nodes), storage, nodeCount };
  if (storage === 'json') return { payload: JSON.stringify(nodes), storage, nodeCount };
  return { nodes, storage, nodeCount };
}

export function writeHierarchy({ nodes, paths, payload, storage, nodeCount }, db = prisma) {
  if (storage === 'ltree') return writeLtreeHierarchy({ paths, storage, nodeCount }, db);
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

export function readHierarchy(id, db = prisma, timing) {
  return timedStage(timing, 'postgresReadMs', () => db.hierarchy.findUnique({ where: { id } }));
}

export async function readNodes(hierarchy, db = prisma, timing) {
  if (hierarchy.storage === 'ltree') {
    const paths = await readPaths(hierarchy, db, timing);
    return timedStage(timing, 'pathConversionMs', () => fromPathRecords(paths));
  }
  if (hierarchy.storage === 'json') {
    const payload = await readJsonText(hierarchy, db, timing);
    return timedStage(timing, 'storageJsonParseMs', () => JSON.parse(payload));
  }
  if (hierarchy.storage === 'protobuf') {
    const bytes = await readProtobuf(hierarchy, db, timing);
    return timedStage(timing, 'storageProtobufDecodeMs', () => decodeNodes(bytes));
  }
  return timedStage(timing, 'postgresReadMs', () => db.adjacencyNode.findMany({
    where: { hierarchyId: hierarchy.id },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, parentId: true, label: true, description: true, sortOrder: true },
  }));
}

export async function readPaths(hierarchy, db = prisma, timing) {
  if (hierarchy.storage === 'ltree') {
    return timedStage(timing, 'postgresReadMs', () => readLtreePaths(hierarchy.id, db));
  }
  const nodes = await readNodes(hierarchy, db, timing);
  return timedStage(timing, 'pathConversionMs', () => toPathRecords(nodes));
}

export async function readProtobuf(hierarchy, db = prisma, timing) {
  if (hierarchy.storage === 'protobuf') {
    const { payload } = await timedStage(timing, 'postgresReadMs', () => db.protobufHierarchy.findUniqueOrThrow({
      where: { hierarchyId: hierarchy.id },
      select: { payload: true },
    }));
    return payload;
  }
  const nodes = await readNodes(hierarchy, db, timing);
  return timedStage(timing, 'protobufEncodeMs', () => encodeNodes(nodes));
}

export async function readJsonText(hierarchy, db = prisma, timing) {
  if (hierarchy.storage !== 'json') throw new Error('Stored JSON text is available only for JSON storage');
  const { payload } = await timedStage(timing, 'postgresReadMs', () => db.jsonHierarchy.findUniqueOrThrow({
    where: { hierarchyId: hierarchy.id },
    select: { payload: true },
  }));
  return payload;
}
