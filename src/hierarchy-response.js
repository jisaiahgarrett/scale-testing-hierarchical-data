import { fromPathRecords } from './paths.js';
import { decodeNodes } from './protobuf.js';

export const hierarchyOperation = `
  query Hierarchy($id: ID!, $typed: Boolean!, $protobuf: Boolean!, $paths: Boolean!, $text: Boolean!) {
    hierarchy(id: $id) {
      __typename
      id
      nodeCount
      nodes @include(if: $typed) { __typename id parentId label description sortOrder }
      protobuf @include(if: $protobuf)
      jsonText @include(if: $text)
      paths @include(if: $paths) { __typename path label description sortOrder }
    }
  }
`;

export function hierarchyVariables(id, format) {
  return { id, typed: format === 'typed', protobuf: format === 'protobuf', paths: format === 'path', text: format === 'text' };
}

export function hierarchyNodes(hierarchy, measure = (_stage, operation) => operation()) {
  if (hierarchy?.jsonText !== undefined) {
    return measure('storedJsonParseMs', () => JSON.parse(hierarchy.jsonText));
  }
  if (hierarchy?.paths) return measure('pathConversionMs', () => fromPathRecords(hierarchy.paths));
  if (hierarchy?.protobuf) {
    const bytes = measure('base64DecodeMs', () => bytesFromBase64(hierarchy.protobuf));
    return measure('protobufDecodeMs', () => decodeNodes(bytes));
  }
  return hierarchy?.nodes;
}

function bytesFromBase64(payload) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(payload);

  const decoded = atob(payload);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < bytes.length; index++) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}
