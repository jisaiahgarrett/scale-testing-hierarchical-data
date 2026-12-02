# scale-testing-hierarchical-data
Measure how PostgreSQL storage and GraphQL payload encoding affect full-hierarchy reads and Excel imports as node count grows.

See the [benchmark specification](docs/SPEC.md) for the full design and acceptance checks.

## Local setup

Use Docker with Compose v2 to build the application and start PostgreSQL. Compose initializes the schema before the app starts. PostgreSQL data persists in a named volume.

```sh
docker compose up --build -d app
```

The app listens at `http://localhost:3000`. Set `APP_PORT` to use another host port.

To open your own workbook, copy it into the running container and import it. The command prints the hierarchy ID. Open `http://localhost:3000/?id=<id>` with that ID.

```sh
docker compose cp ./hierarchy.xlsx app:/tmp/hierarchy.xlsx
docker compose exec app npm run import -- /tmp/hierarchy.xlsx adjacency
```

Available storage names are `adjacency`, `protobuf`, `json`, and `ltree`. Add `&payload=protobuf` to select the Protobuf payload, `&payload=path` to read materialized paths, or `&payload=text` to read a JSON hierarchy as stored text.

Run a quick benchmark at 10 nodes with one trial per variant, or omit the command override to run the default sweep.

```sh
docker compose run --build --rm benchmark npm run benchmark -- --max-nodes 10 --repetitions 1 --refinement-sizes 0
docker compose run --build --rm benchmark
```

The benchmark container includes Chromium and writes `trials.json`, `analysis.json`, and `report.html` to the host's `results/` directory. Open the HTML report in a browser. Set `--output-dir results/<run-name>` to keep runs side by side. To compare imports of an existing workbook already copied into the app container, run `docker compose exec app npm run benchmark:import -- /tmp/hierarchy.xlsx`.

### Read timing breakdown

Use `--read-timing` to add stage measurements to an ordinary sweep. Use `--compare-read-timing` to run adjacent timing-on and timing-off reads at one node count. The paired comparison defaults to 10,000 nodes and can be set with `--timing-node-count`.

```sh
docker compose run --build --rm benchmark npm run benchmark -- --compare-read-timing --output-dir results/read-timing
```

The report lists every tested combination with p75 time to first visible rows. The green-to-red scale compares times within the same node count. The detailed timing table shows each stage and its sample count. Some stages overlap, including server stages within GraphQL execution and cache work within Apollo result processing.

For host-side development, install the pinned Node version with [mise](https://mise.jdx.dev/) and install the dependencies from the npm lockfile.

```sh
mise install
mise exec -- npm ci
mise exec -- npm test
```

Run the full suite against Compose PostgreSQL and Chromium with `docker compose run --build --rm benchmark npm test`.

Use `docker compose down` to stop the services and keep the database volume.

## Data

Typical workbooks have one to five levels and hundreds to thousands of rows. Each row provides a path in consecutive level columns and a required description for the deepest populated node. The full path identifies a node. Ancestors without their own row have no description. Reject gaps in a populated path and conflicting descriptions for the same path.

Use seeded fixtures with consistent branching and description-length rules and a maximum depth of five. Scale by distinct node count, including implied ancestors. Use the same hierarchy across all representations at each size.

## Read benchmark

Cross adjacency rows, a typed Protobuf blob, and raw JSON text with two GraphQL response formats for six combinations. The serialized representations each store one hierarchy per dataset. Return either typed GraphQL node fields or a Base64 Protobuf payload through the same GraphQL endpoint. Reuse stored Protobuf bytes for the matching response. See the [GraphQL payload decision](docs/adr/0001-graphql-payload-comparison.md).

The seventh combination stores one PostgreSQL `ltree` path per node and returns the materialized paths as GraphQL strings. Each path uses node IDs as segments. The browser derives parent relationships from the paths and presents the same labels and descriptions in the table.

The eighth combination returns stored JSON text as a GraphQL string. The browser parses the GraphQL envelope and the stored JSON separately, then passes the same node records to the table.

Fetch the complete hierarchy and render it with the same React and virtualized TanStack table. Use equivalent Apollo cache state across response formats. Start with branches collapsed and expand a fixed branch from the data already in memory. Run automated Chromium locally against PostgreSQL with fresh browser contexts, empty Apollo caches, warmed server and database, and consistent HTTP compression. Record the environment with the results.

Use p75 time to first visible rows as the primary read metric. Also report LCP, INP, CLS, transferred bytes, and uncompressed response size. The Event Timing observer uses the 16 ms minimum threshold for regular events and also observes first input. Lab INP is null when no value is reported during the trial. [INP measurement details](https://web.dev/articles/inp)

## Import benchmark

Import the same `.xlsx` file into a new hierarchy for each of the four storage representations using a benchmark command. Time file opening through database commit. Report p75 total import time, parsing and validation time, representation preparation time, database write time through commit, and committed database footprint.

Database footprint sums PostgreSQL value sizes for the hierarchy's committed rows. It excludes index and page overhead.

## Scale sweep

Start with 10, 100, 1,000, 10,000, and 100,000 nodes and 20 measured runs per combination and size. Make the ceiling and repetition count configurable and randomize trial order. Use up to eight additional measurement batches by default. Chart the results and refine intervals with reliable pairwise ranking reversals through additional measurements. Show crossover ranges, unresolved intervals, timeouts, and memory failures at their measured sizes. Each size runs in a supervised process. If it exits, the benchmark preserves completed observations and reports unsent trials as failures. An unexplained kill remains an error because the signal alone does not identify its cause. A forced exit between database commit and acknowledgment can leave a benchmark hierarchy in the database.

The `--timeout-ms` setting controls page, GraphQL, and startup health checks. Imports use the applicable database transaction limits.

See the [glossary](GLOSSARY.md) for dataset and benchmark terminology.
