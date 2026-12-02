import { pathToFileURL, fileURLToPath } from 'node:url';
import express from 'express';
import compression from 'compression';
import { buildSchema, graphql } from 'graphql';
import { prisma, readHierarchy, readNodes, readPaths, readProtobuf } from './storage.js';

const schema = buildSchema(`
  type Query {
    hierarchy(id: ID!): Hierarchy
  }
  type Hierarchy {
    id: ID!
    nodeCount: Int!
    storage: String!
    nodes: [Node!]!
    protobuf: String!
    paths: [PathNode!]!
  }
  type PathNode {
    path: String!
    label: String!
    description: String
    sortOrder: Int!
  }
  type Node {
    id: Int!
    parentId: Int
    label: String!
    description: String
    sortOrder: Int!
  }
`);

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function createApp(db = prisma) {
  const app = express();
  app.use(compression());
  app.get('/health', (_request, response) => response.json({ ok: true }));
  app.post('/graphql', express.json(), async (request, response) => {
    const { query, operationName, variables } = request.body ?? {};
    if (typeof query !== 'string') {
      response.status(400).json({ errors: [{ message: 'Expected a GraphQL query' }] });
      return;
    }
    const result = await graphql({
      schema,
      source: query,
      operationName,
      variableValues: variables,
      rootValue: {
        async hierarchy({ id }) {
          if (!uuidPattern.test(id)) return null;
          const hierarchy = await readHierarchy(id, db);
          return hierarchy && {
            ...hierarchy,
            nodes: () => readNodes(hierarchy, db),
            paths: () => readPaths(hierarchy, db),
            async protobuf() {
              const bytes = await readProtobuf(hierarchy, db);
              return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
            },
          };
        },
      },
    });
    response.set('Cache-Control', 'no-store').json(result);
  });
  app.use(express.static(fileURLToPath(new URL('../dist/', import.meta.url))));
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST ?? '127.0.0.1';
  const port = Number(process.env.PORT ?? 3000);
  await prisma.$connect();
  const server = createApp().listen(port, host, () => {
    console.log(`Hierarchy benchmark listening at http://${host}:${server.address().port}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close(() => prisma.$disconnect()));
  }
}
