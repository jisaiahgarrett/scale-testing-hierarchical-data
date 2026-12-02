import { Prisma } from '@prisma/client';

export async function writeLtreeHierarchy({ paths, storage, nodeCount }, db) {
  return db.$transaction(async tx => {
    const hierarchy = await tx.hierarchy.create({ data: { storage, nodeCount } });
    for (let offset = 0; offset < paths.length; offset += 5000) {
      const records = paths.slice(offset, offset + 5000);
      const values = records.map(({ path, label, description, sortOrder }) => Prisma.sql`
        (${hierarchy.id}::uuid, ${path}::public.ltree, ${label}, ${description}, ${sortOrder})
      `);
      await tx.$executeRaw`
        INSERT INTO "LtreeNode" ("hierarchyId", path, label, description, "sortOrder")
        VALUES ${Prisma.join(values)}
      `;
    }
    return hierarchy;
  }, { timeout: 120_000 });
}

export function readLtreePaths(id, db) {
  return db.$queryRaw`
    SELECT path::text AS path, label, description, "sortOrder"
    FROM "LtreeNode"
    WHERE "hierarchyId" = ${id}::uuid
    ORDER BY "sortOrder"
  `;
}
