export function toPathRecords(nodes) {
  const paths = new Map();
  return nodes.map(({ id, parentId, label, description, sortOrder }) => {
    const path = parentId === null ? String(id) : `${paths.get(parentId)}.${id}`;
    paths.set(id, path);
    return { path, label, description, sortOrder };
  });
}

export function fromPathRecords(paths) {
  return paths.map(({ path, label, description, sortOrder }) => {
    const end = path.lastIndexOf('.');
    const parentStart = end < 0 ? -1 : path.lastIndexOf('.', end - 1);
    return {
      id: Number(path.slice(end + 1)),
      parentId: end < 0 ? null : Number(path.slice(parentStart + 1, end)),
      label,
      description,
      sortOrder,
    };
  });
}
