# Hierarchy storage and GraphQL payload benchmark

## Problem Statement

We need to know how PostgreSQL storage and GraphQL payload encoding affect the time it takes to import and display hierarchical Excel data. Typical workbooks contain one to five levels and hundreds to thousands of rows. As hierarchies grow, the fastest combination may change. We need repeatable measurements that show where the ranking changes and where the results remain uncertain.

## Solution

Build a local benchmark with a Node backend, Prisma, PostgreSQL, and a React table using Apollo and TanStack Table. Measure the six original full-hierarchy read combinations, a PostgreSQL `ltree` read with GraphQL path strings, and four workbook import variants. Plot results by distinct node count and collect additional samples around measured ranking reversals.

## User Stories

1. As a workbook author, I want numbered level columns and a required description column, so that I can express a hierarchy in Excel.
2. As a workbook author, I want labels under different parents to identify different nodes, so that repeated labels retain their context.
3. As a workbook author, I want missing ancestors inferred, so that I can describe a descendant without listing every ancestor in a separate row.
4. As a workbook author, I want descriptions assigned to the deepest populated node, so that a row describes the intended node.
5. As a workbook author, I want gaps and conflicting descriptions rejected, so that invalid paths do not create ambiguous hierarchies.
6. As a benchmark operator, I want seeded workbooks with exact node counts, so that I can repeat the same experiment.
7. As a benchmark operator, I want each representation to contain the same hierarchy, so that differences reflect the storage and response choices.
8. As a benchmark operator, I want adjacency rows, Protobuf bytes, and JSON text compared in PostgreSQL, so that I can choose among the three storage formats.
9. As a benchmark operator, I want both payload formats delivered through GraphQL, so that the API protocol stays constant.
10. As a benchmark operator, I want matching representations to reuse stored data when possible, so that the results reflect the benefit of the fast path.
11. As a table user, I want the entire hierarchy fetched on open, so that expanding a branch uses data already in memory.
12. As a table user, I want to see the same labels, descriptions, and order in every mode, so that I can use the table consistently.
13. As a benchmark operator, I want fresh browser contexts and consistent server warmup, so that repeated reads begin under comparable conditions.
14. As a benchmark operator, I want time to first visible rows and lab Web Vitals, so that I can compare when data appears and how the page responds.
15. As a benchmark operator, I want compressed transfer size and uncompressed response size, so that I can see the cost of delivering each payload.
16. As a benchmark operator, I want to time imports from file open through commit, so that I can compare creating a hierarchy from Excel.
17. As a benchmark operator, I want import phase timings and database footprint, so that I can see where each representation spends time and space.
18. As a benchmark operator, I want configurable scale and repetition limits, so that I can run smoke checks and larger experiments.
19. As a benchmark operator, I want charts and refined crossover ranges, so that I can see where the ranking changes.
20. As a benchmark operator, I want uncertain rankings and failed trials recorded, so that the report reflects the limits of the measurements.
21. As a benchmark operator, I want environment and run settings recorded, so that another operator can reproduce or interpret the results.
22. As a benchmark operator, I want to compare PostgreSQL `ltree` storage with materialized path strings in GraphQL, so that I can see how this read and import path scales alongside the original matrix.

## Implementation Decisions

- Read consecutive Excel level columns as a node path. Full paths identify nodes. A workbook row supplies the description of its deepest populated node. Implied ancestors have no description until a row supplies one. Reject gaps and conflicting descriptions for a path.
- Use deterministic fixture generation with consistent branching and description-length rules, a depth cap of five, and exact distinct node counts. Use the same workbook for every variant at a given size.
- Use a common logical node record with an ID, parent ID, label, optional description, and ordering. Store adjacency records as individual rows with parent references. Store one typed Protobuf binary value or one raw JSON text value per hierarchy in the other two representations.
- Cross all three storage representations with two GraphQL response formats through one endpoint and JSON envelope. Return either typed GraphQL node fields or a Base64 string containing the typed Protobuf hierarchy. When serving Protobuf from Protobuf storage, Base64-encode the stored bytes directly. JSON text is parsed to supply the typed GraphQL fields.
- Add a seventh read combination that stores one PostgreSQL `ltree` path per node and returns those paths as GraphQL strings with the node display fields. Use stable node IDs as path segments, preserving workbook labels independently. Recover parent relationships from the path in the browser and render the same table. Enable `ltree` during database setup and include it in the import comparison.
- Fetch the complete hierarchy into the React client with Apollo and render it with the same virtualized TanStack table. Keep Apollo cache conditions equivalent and start each measured trial with an empty cache. Start with branches collapsed and script a fixed branch expansion from the materialized data.
- Run automated Chromium locally against a warmed Node server and PostgreSQL. Use a fresh browser context for each measured read and identical HTTP compression settings. Report p75 time to first visible rows as the primary read metric, with lab LCP, INP, CLS, transferred bytes, and uncompressed response size.
- Use a command to import the same workbook as a new hierarchy for each storage representation. Measure p75 total time from opening the workbook through commit. Report workbook parsing and validation, representation preparation, database write through commit, and committed database footprint. Keep footprint collection outside the timed import.
- Start the sweep at 10, 100, 1,000, 10,000, and 100,000 nodes with 20 measured runs per variant and size. Allow a configurable ceiling and repetition count. Randomize trial order and record the fixture seed, run configuration, browser, machine, and database environment.
- Compare read combinations and import variants pairwise within their respective workloads. After the initial sweep, sample inside intervals with reliable ranking reversals and repeat measurements at uncertain sizes. Chart measured points with crossover ranges, unresolved intervals, timeouts, and memory failures. Support multiple observed reversals for a pair.

## Testing Decisions

- Use the benchmark command as the main end-to-end seam. A small deterministic run should import a fixture through all four write variants, exercise all seven reads against PostgreSQL, and generate results with the expected trial records and chart series.
- Use the workbook import command and public GraphQL endpoint to verify boundary behavior. Check implied ancestors, descriptions, same-label nodes under different parents, stable ordering, rejection of gaps and conflicting descriptions, and equivalence of decoded responses across all seven read combinations.
- Use automated Chromium to verify that visible rows appear and the scripted expansion shows the expected children using the already fetched hierarchy. Check that browser timings and payload sizes are recorded, and that unavailable metrics retain an explicit missing value.
- Feed deterministic synthetic observations to the analysis layer to verify crossover reporting without relying on noisy elapsed times in tests. Cover a reliable reversal, multiple observed reversals, an unresolved interval, and a failed trial.
- Assert output and observable behavior. Keep measured latencies out of pass/fail assertions. The repository has no existing implementation or test suite to reuse.

## Out of Scope

- Branch-on-demand reads and server-side pagination.
- Editing nodes, replacing existing hierarchies, and timing browser uploads.
- A separate binary HTTP endpoint or a custom binary GraphQL response envelope.
- Production benchmarks and field Web Vitals.

## Further Notes

The read crossover applies to a combination of storage and response format under the recorded conditions. The initial sweep can locate reversals within sampled intervals. The search resolves measured ranges, and short-lived reversals between sampled sizes may go undetected.

## Read timing breakdown

Add opt-in stage measurements for all full-hierarchy read cases. Collect timings during the real Chromium read with the same Apollo cache policy, HTTP compression, and table. Run a paired timing-on and timing-off check under the same conditions to estimate measurement overhead. Use 10,000 nodes for the first detailed comparison.

- Measure PostgreSQL read elapsed time, server-side payload encoding and decoding, GraphQL execution, and response JSON serialization. GraphQL execution encloses resolver work, including database reads and payload conversions.
- Record browser request and response milestones, response JSON parsing, Base64 decoding, and Protobuf decoding. Measure Apollo result processing from parsed response to data available to React. That elapsed interval includes cache work and result delivery. Add a separate cache-write measurement if the interval accounts for a substantial portion of the observed gap.
- Preserve timings per trial and add a side-by-side report at a selected node count. Show stage p75 beside end-to-end p75. Display overlapping stages independently and omit unavailable values from timing summaries while preserving their missing state in raw trials.
- Include every tested read combination in a time-to-first-visible-rows table. Show p75 in milliseconds per node count and apply a green-to-red scale within each count. Keep numeric values visible and leave cells with no successful measurements neutral.
- Add an eighth read case that returns the stored JSON text directly as a GraphQL string, with the normal GraphQL JSON envelope. Parse that inner string in the browser and time it separately from parsing the envelope. Compare it with the existing stored-Protobuf and PostgreSQL `ltree` path responses. Keep the workbook import benchmark unchanged.
