# scale-testing-hierarchical-data
Measure how PostgreSQL storage and GraphQL payload encoding affect full-hierarchy reads and Excel imports as node count grows.

See the [benchmark specification](docs/SPEC.md) for the full design and acceptance checks.

## Data

Typical workbooks have one to five levels and hundreds to thousands of rows. Each row provides a path in consecutive level columns and a required description for the deepest populated node. The full path identifies a node. Ancestors without their own row have no description. Reject gaps in a populated path and conflicting descriptions for the same path.

Use seeded fixtures with consistent branching and description-length rules and a maximum depth of five. Scale by distinct node count, including implied ancestors. Use the same hierarchy across all representations at each size.

## Read benchmark

Cross three PostgreSQL storage representations with two GraphQL response formats for six combinations. Use Node and Prisma to read adjacency rows with parent pointers, a typed Protobuf blob, or raw JSON text. The serialized representations each store one hierarchy per dataset. Return either typed GraphQL node fields or a Base64 Protobuf payload through the same GraphQL endpoint. Reuse stored Protobuf bytes for the matching response. See the [GraphQL payload decision](docs/adr/0001-graphql-payload-comparison.md).

Fetch the complete hierarchy and render it with the same React and virtualized TanStack table. Use equivalent Apollo cache state across response formats. Start with branches collapsed and expand a fixed branch from the data already in memory. Run automated Chromium locally against PostgreSQL with fresh browser contexts, empty Apollo caches, warmed server and database, and consistent HTTP compression. Record the environment with the results.

Use p75 time to first visible rows as the primary read metric. Also report LCP, INP, CLS, transferred bytes, and uncompressed response size.

## Import benchmark

Import the same `.xlsx` file into a new hierarchy for each storage representation using a benchmark command. Time file opening through database commit. Report p75 total import time, parsing and validation time, representation preparation time, database write time through commit, and committed database footprint.

## Scale sweep

Start with 10, 100, 1,000, 10,000, and 100,000 nodes and 20 measured runs per combination and size. Make the ceiling and repetition count configurable and randomize trial order. Chart the results and refine intervals with reliable pairwise ranking reversals through additional measurements. Show crossover ranges, unresolved intervals, timeouts, and memory failures at their measured sizes.

See the [glossary](GLOSSARY.md) for dataset and benchmark terminology.
