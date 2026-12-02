import protobuf from 'protobufjs/light.js';

const schema = protobuf.Root.fromJSON({
  nested: {
    Hierarchy: { fields: { nodes: { id: 1, type: 'Node', rule: 'repeated' } } },
    Node: {
      fields: {
        id: { id: 1, type: 'uint32' },
        parentId: { id: 2, type: 'uint32' },
        label: { id: 3, type: 'string' },
        description: { id: 4, type: 'string' },
        sortOrder: { id: 5, type: 'uint32' },
      },
    },
  },
}).lookupType('Hierarchy');

export function encodeNodes(nodes) {
  return schema.encode({ nodes }).finish();
}

export function decodeNodes(payload) {
  return schema.decode(payload).nodes.map(node => ({
    id: node.id,
    parentId: Object.hasOwn(node, 'parentId') ? node.parentId : null,
    label: node.label,
    description: Object.hasOwn(node, 'description') ? node.description : null,
    sortOrder: node.sortOrder,
  }));
}
