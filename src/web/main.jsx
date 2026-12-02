import React, { useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApolloClient, HttpLink, InMemoryCache, gql } from '@apollo/client';
import { ApolloProvider, useQuery } from '@apollo/client/react';
import { readTimingHeader } from '../read-timing.js';
import { flexRender, getCoreRowModel, getExpandedRowModel, useReactTable } from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { hierarchyNodes, hierarchyOperation, hierarchyVariables } from '../hierarchy-response.js';
import { createBrowserReadTiming } from './read-timing.js';
import './styles.css';

const readTiming = createBrowserReadTiming();
const cache = new InMemoryCache({ typePolicies: { Node: { keyFields: false } } });
readTiming?.instrumentCache(cache);
const client = new ApolloClient({
  link: new HttpLink({
    uri: '/graphql',
    ...(readTiming && { fetch: readTiming.timedFetch, headers: { [readTimingHeader]: '1' } }),
  }),
  cache,
});

const hierarchyQuery = gql(hierarchyOperation);

function buildTree(records) {
  const nodes = new Map(records.map(record => [record.id, { ...record, children: [] }]));
  const roots = [];
  for (const node of nodes.values()) {
    if (node.parentId === null) roots.push(node);
    else nodes.get(node.parentId).children.push(node);
  }
  return roots;
}

const columns = [
  {
    accessorKey: 'label',
    header: 'Label',
    cell: ({ row, getValue }) => (
      <span className="label" style={{ paddingInlineStart: 18 * row.depth }}>
        {row.getCanExpand() ? (
          <button
            type="button"
            data-expand-node={row.id}
            aria-expanded={row.getIsExpanded()}
            aria-label={`${row.getIsExpanded() ? 'Collapse' : 'Expand'} ${getValue()}`}
            onClick={row.getToggleExpandedHandler()}
          >
            {row.getIsExpanded() ? '−' : '+'}
          </button>
        ) : <span className="spacer" />}
        <span>{getValue()}</span>
      </span>
    ),
  },
  { accessorKey: 'description', header: 'Description' },
];

function HierarchyTable({ records }) {
  const data = useMemo(() => buildTree(records), [records]);
  const table = useReactTable({
    data,
    columns,
    getRowId: node => String(node.id),
    getSubRows: node => node.children,
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
  });
  const scroll = useRef(null);
  const rows = table.getRowModel().rows;
  const viewport = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 42,
    overscan: 5,
  });
  return (
    <div className="table" role="table" aria-label="Hierarchy" aria-rowcount={rows.length + 1}>
      <div className="heading" role="row">
        {table.getFlatHeaders().map(header => (
          <div role="columnheader" key={header.id}>
            {flexRender(header.column.columnDef.header, header.getContext())}
          </div>
        ))}
      </div>
      <div ref={scroll} className="scroll" role="rowgroup">
        <div className="rows" style={{ height: viewport.getTotalSize() }}>
          {viewport.getVirtualItems().map(item => {
            const row = rows[item.index];
            return (
              <div
                className="row"
                data-hierarchy-row={row.id}
                aria-rowindex={item.index + 2}
                key={row.id}
                role="row"
                style={{ height: item.size, transform: `translateY(${item.start}px)` }}
              >
                {row.getVisibleCells().map(cell => (
                  <div role="cell" key={cell.id}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Hierarchy({ id, payload }) {
  const { data, error, loading } = useQuery(hierarchyQuery, {
    variables: hierarchyVariables(id, payload),
  });
  const hierarchy = data?.hierarchy;
  if (hierarchy) readTiming?.markDataAvailable();
  const records = useMemo(() => hierarchyNodes(hierarchy, readTiming?.measure), [hierarchy]);
  if (loading) return <p role="status">Loading hierarchy…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  if (!hierarchy) return <p role="alert">Hierarchy not found.</p>;
  return <HierarchyTable records={records} />;
}

function App() {
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  const requestedPayload = params.get('payload');
  const payload = ['protobuf', 'path', 'text'].includes(requestedPayload) ? requestedPayload : 'typed';
  const [input, setInput] = useState(id ?? '');
  return (
    <main>
      <h1>Hierarchy benchmark</h1>
      <form method="get">
        <label htmlFor="hierarchy-id">Hierarchy ID</label>
        <input id="hierarchy-id" name="id" required value={input} onChange={event => setInput(event.target.value)} />
        <label htmlFor="payload">Response format</label>
        <select id="payload" name="payload" defaultValue={payload}>
          <option value="typed">Typed GraphQL fields</option>
          <option value="protobuf">Protobuf</option>
          <option value="path">Materialized paths</option>
          <option value="text">Stored JSON text (JSON storage)</option>
        </select>
        <button type="submit">Open hierarchy</button>
      </form>
      {id && <Hierarchy id={id} payload={payload} />}
    </main>
  );
}

createRoot(document.getElementById('root')).render(
  <ApolloProvider client={client}><App /></ApolloProvider>,
);
