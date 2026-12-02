import { nearestRankP75, rankingPercentile as percentile } from './percentiles.js';
import { analyzeReadTiming } from './read-timing-analysis.mjs';
const primaryMetric = { read: 'firstRowsMs', import: 'totalImportMs' };
const colors = ['#2159b8', '#a64519', '#167351', '#7244a1', '#a22a63', '#54691a', '#00798a', '#9c7100'];
const metricLabels = {
  firstRowsMs: 'Time to first visible rows (ms)',
  lcpMs: 'Largest Contentful Paint (ms)',
  inpMs: 'Interaction to Next Paint (ms)',
  cls: 'Cumulative Layout Shift (score)',
  transferredBytes: 'Transferred response size (bytes)',
  compressedBytes: 'Encoded response body (bytes)',
  uncompressedBytes: 'Uncompressed response body (bytes)',
  totalImportMs: 'Total workbook import time (ms)',
  parseAndValidateMs: 'Workbook parsing and validation (ms)',
  prepareMs: 'Representation preparation (ms)',
  databaseWriteMs: 'Database write through commit (ms)',
  databaseFootprintBytes: 'Committed database footprint (bytes)',
};

function quantileIndices(count) {
  // Scale the binomial mass relative to its mode to avoid underflow in the tails.
  const mode = Math.floor((count + 1) * percentile);
  const mass = Array(count + 1);
  mass[mode] = 1;
  for (let k = mode; k > 0; k--) {
    mass[k - 1] = mass[k] * k / (count - k + 1) * (1 - percentile) / percentile;
  }
  for (let k = mode; k < count; k++) {
    mass[k + 1] = mass[k] * (count - k) / (k + 1) * percentile / (1 - percentile);
  }
  const tailLimit = mass.reduce((sum, value) => sum + value, 0) * 0.025;
  let first = 0;
  let lowerTail = mass[0];
  while (lowerTail <= tailLimit) lowerTail += mass[++first];
  let last = count;
  let upperTail = mass[count];
  while (upperTail <= tailLimit) upperTail += mass[--last];
  return [first - 1, last];
}

function summarize(values, indicesByCount) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!indicesByCount.has(sorted.length)) {
    indicesByCount.set(sorted.length, quantileIndices(sorted.length));
  }
  const [lowerIndex, upperIndex] = indicesByCount.get(sorted.length);
  return {
    count: sorted.length,
    p75: nearestRankP75(sorted),
    lower: sorted[lowerIndex] ?? null,
    upper: sorted[upperIndex] ?? null,
  };
}

function rank(first, second, minSamples) {
  if (!first || !second || Math.min(first.count, second.count) < minSamples) return null;
  if (first.upper !== null && second.lower !== null && first.upper < second.lower) return 0;
  if (second.upper !== null && first.lower !== null && second.upper < first.lower) return 1;
  return null;
}

function compare(workload, variants, sizes, observations, minSamples) {
  const metric = primaryMetric[workload];
  const [first, second] = variants;
  const rankings = sizes.map(nodeCount => {
    const pair = [first, second].map(variant => observations.get(JSON.stringify([workload, variant, nodeCount])));
    const winnerIndex = rank(pair[0]?.metrics[metric], pair[1]?.metrics[metric], minSamples);
    return {
      nodeCount,
      winner: winnerIndex === null ? null : variants[winnerIndex],
      attempts: Math.max(...pair.map(group => group?.attempts ?? 0)),
    };
  });
  return { workload, metric, variants, rankings };
}

function findCrossovers(comparisons) {
  const crossovers = [];
  for (const { workload, metric, variants, rankings } of comparisons) {
    let previous = null;
    let uncertain = [];
    for (const point of rankings) {
      if (point.winner === null) {
        uncertain.push(point.nodeCount);
        continue;
      }
      if (previous && previous.winner !== point.winner) {
        crossovers.push({
          workload, metric, variants,
          lower: previous.nodeCount,
          upper: point.nodeCount,
          lowerWinner: previous.winner,
          upperWinner: point.winner,
          uncertain,
          status: uncertain.length ? 'unresolved' : 'bracketed',
        });
      }
      previous = point;
      uncertain = [];
    }
  }
  return crossovers;
}

export function analyzeTrials(trials, { minSamples = 5 } = {}) {
  const groups = new Map();
  const workloads = new Map();
  const failures = [];
  for (const trial of trials) {
    const { workload, variant, nodeCount, status, metrics } = trial;
    if (status !== 'ok') failures.push(trial);
    if (trial.readTimingEnabled === true) continue;
    const key = JSON.stringify([workload, variant, nodeCount]);
    if (!groups.has(key)) groups.set(key, { workload, variant, nodeCount, attempts: 0, samples: new Map() });
    const group = groups.get(key);
    group.attempts++;
    if (!workloads.has(workload)) workloads.set(workload, { variants: new Set(), sizes: new Set() });
    workloads.get(workload).variants.add(variant);
    workloads.get(workload).sizes.add(nodeCount);

    if (status !== 'ok') continue;
    for (const [metric, value] of Object.entries(metrics ?? {})) {
      if (!Number.isFinite(value)) continue;
      if (!group.samples.has(metric)) group.samples.set(metric, []);
      group.samples.get(metric).push(value);
    }
  }

  const observations = new Map();
  const seriesByKey = new Map();
  const indicesByCount = new Map();
  for (const [key, group] of groups) {
    const { workload, variant, nodeCount, attempts, samples } = group;
    const metrics = {};
    for (const [metric, values] of samples) {
      const summary = summarize(values, indicesByCount);
      metrics[metric] = summary;
      const seriesKey = JSON.stringify([workload, metric, variant]);
      if (!seriesByKey.has(seriesKey)) seriesByKey.set(seriesKey, { workload, metric, variant, points: [] });
      seriesByKey.get(seriesKey).points.push({ nodeCount, ...summary });
    }
    observations.set(key, { attempts, metrics });
  }

  const comparisons = [];
  for (const [workload, { variants, sizes }] of workloads) {
    if (!Object.hasOwn(primaryMetric, workload)) continue;
    const keys = [...variants].sort();
    const orderedSizes = [...sizes].sort((a, b) => a - b);
    for (const [index, first] of keys.entries()) {
      for (const second of keys.slice(index + 1)) {
        comparisons.push(compare(workload, [first, second], orderedSizes, observations, minSamples));
      }
    }
  }
  const series = [...seriesByKey.values()];
  for (const entry of series) entry.points.sort((a, b) => a.nodeCount - b.nodeCount);
  const reads = workloads.get('read');
  const nodeCounts = [...(reads?.sizes ?? [])].sort((a, b) => a - b);
  const readVariants = [...(reads?.variants ?? [])].sort().map(variant => ({
    variant,
    firstRowsMs: nodeCounts.map(nodeCount =>
      observations.get(JSON.stringify(['read', variant, nodeCount]))?.metrics.firstRowsMs?.p75 ?? null),
  }));
  return {
    series, comparisons, crossovers: findCrossovers(comparisons), failures,
    firstRowsComparison: { nodeCounts, readVariants },
    readTiming: analyzeReadTiming(trials),
  };
}

export function suggestMeasurements(analysis, { maxSizes = 8, maxTrialsPerSize = 40, minWidth = 1 } = {}) {
  const candidates = new Map();
  const add = (nodeCount, reason) => {
    if (!candidates.has(nodeCount)) candidates.set(nodeCount, { nodeCount, reason });
  };

  const unresolved = analysis.comparisons.flatMap(({ rankings }) => rankings)
    .filter(point => point.winner === null && point.attempts < maxTrialsPerSize);
  const canResample = new Set(unresolved.map(point => point.nodeCount));
  for (const range of analysis.crossovers) {
    if (range.status === 'unresolved') {
      for (const size of range.uncertain) {
        if (canResample.has(size)) add(size, 'resample');
      }
    } else if (range.upper - range.lower > Math.max(1, minWidth)) {
      add(Math.floor((range.lower + range.upper) / 2), 'refine');
    }
  }
  for (const point of unresolved) add(point.nodeCount, 'resample');
  return [...candidates.values()].slice(0, maxSizes);
}

export async function runRefinement(initialTrials, measure, {
  maxSizes = 8,
  maxTrialsPerSize = 40,
  minWidth = 1,
  minSamples = 5,
} = {}) {
  const trials = [...initialTrials];
  const measurements = [];
  let analysis = analyzeTrials(trials, { minSamples });
  for (let index = 0; index < maxSizes; index++) {
    const [request] = suggestMeasurements(analysis, { maxSizes: 1, maxTrialsPerSize, minWidth });
    if (!request) break;

    const additional = await measure(request);
    if (!Array.isArray(additional) || !additional.length ||
      additional.some(trial => trial.nodeCount !== request.nodeCount)) {
      throw new TypeError('The measurement callback must return trial records for the requested node count');
    }
    measurements.push(request);
    trials.push(...additional);
    analysis = analyzeTrials(trials, { minSamples });
  }
  return { trials, analysis, measurements };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function renderFirstRowsComparison(comparison, timingLabel) {
  if (!comparison?.readVariants.length) return '';
  const { nodeCounts, readVariants } = comparison;
  const ranges = nodeCounts.map((_, index) => {
    const values = readVariants.map(row => row.firstRowsMs[index]).filter(Number.isFinite);
    return { min: Math.min(...values), max: Math.max(...values) };
  });
  const heading = nodeCounts.map(nodeCount => `<th scope="col">${nodeCount.toLocaleString('en-US')}</th>`).join('');
  const rows = readVariants.map(({ variant, firstRowsMs }) => {
    const cells = firstRowsMs.map((value, index) => {
      if (value === null) return '<td>—</td>';
      const { min, max } = ranges[index];
      const color = max > min
        ? ` style="background-color:hsl(${Math.round(120 * (max - value) / (max - min))} 65% 88%)"`
        : '';
      return `<td${color}>${value.toLocaleString('en-US', { maximumFractionDigits: 3 })}</td>`;
    }).join('');
    return `<tr><th scope="row">${escapeHtml(variant)}</th>${cells}</tr>`;
  }).join('');
  return `<div class="scroll"><table class="first-rows-comparison">
<caption>Time to first visible rows at p75 (ms)${timingLabel}</caption>
<thead><tr><th scope="col">Variant / node count</th>${heading}</tr></thead><tbody>${rows}</tbody></table></div>
<p>Within each node count, green indicates faster times and red indicates slower times. — indicates no successful timing.</p>`;
}

const stageLabels = {
  postgresReadMs: 'PostgreSQL reads',
  storageJsonParseMs: 'Stored JSON parsing',
  storageProtobufDecodeMs: 'Stored Protobuf decoding',
  protobufEncodeMs: 'Protobuf encoding',
  base64EncodeMs: 'Base64 encoding',
  pathConversionMs: 'Path conversion',
  graphqlMs: 'GraphQL execution',
  responseJsonSerializeMs: 'Response JSON serialization',
  requestStartMs: 'Request start',
  responseStartMs: 'Response start',
  responseEndMs: 'Response end',
  responseJsonParseMs: 'Response JSON parsing',
  apolloResultProcessingMs: 'Apollo result processing',
  apolloCacheWriteMs: 'Apollo cache writes',
  base64DecodeMs: 'Base64 decoding',
  protobufDecodeMs: 'Protobuf decoding',
  storedJsonParseMs: 'Stored JSON payload parsing',
  dataToFirstRowsMs: 'Data available to first visible rows',
};

function timingCell(result) {
  if (!result?.count) return '<td>— <small>n=0</small></td>';
  const value = result.p75.toLocaleString('en-US', { maximumFractionDigits: 3 });
  return `<td>${value} <small>n=${result.count}</small></td>`;
}

function renderReadTiming(sizes, selectedNodeCount) {
  if (!sizes?.length) return '';
  const selected = sizes.some(({ nodeCount }) => nodeCount === selectedNodeCount)
    ? selectedNodeCount : sizes.at(-1).nodeCount;
  const tables = sizes.map(({ nodeCount, variants }) => {
    const rows = [`<tr><th scope="row">Time to first visible rows</th>${variants
      .map(variant => timingCell(variant.firstRows)).join('')}</tr>`];
    for (const group of ['server', 'network', 'browser']) {
      const stages = new Set(variants.flatMap(variant => Object.keys(variant.stages[group] ?? {})));
      for (const stage of stages) {
        const label = escapeHtml(stageLabels[stage] ?? stage);
        rows.push(`<tr><th scope="row">${group} · ${label}</th>${variants
          .map(variant => timingCell(variant.stages[group]?.[stage])).join('')}</tr>`);
      }
    }
    const columns = variants.map(variant => `<th scope="col">${escapeHtml(variant.variant)}</th>`).join('');
    const overhead = variants.some(variant => variant.overhead) ? `<div class="scroll"><table>
<caption>Instrumentation overhead at p75 (ms)</caption>
<thead><tr><th scope="col">Variant</th><th scope="col">Control</th><th scope="col">Timed</th><th scope="col">Timed minus control, paired</th></tr></thead>
<tbody>${variants.map(({ variant, overhead }) => `<tr><th scope="row">${escapeHtml(variant)}</th>${timingCell(overhead?.control)}${timingCell(overhead?.timed)}${timingCell(overhead?.delta)}</tr>`).join('')}</tbody>
</table></div>` : '';
    const missing = variants.flatMap(({ variant, missingStages }) => Object.entries(missingStages ?? {})
      .map(([stage, count]) => `<li>${escapeHtml(variant)} · ${escapeHtml(stage)} · n=${count}</li>`));
    const diagnostics = missing.length
      ? `<h3>Missing expected stage observations</h3><ul>${missing.join('')}</ul>` : '';
    return `<details${nodeCount === selected ? ' open' : ''}><summary>${nodeCount.toLocaleString('en-US')} nodes</summary>
<div class="scroll"><table><caption>Instrumented reads at p75 (ms)</caption>
<thead><tr><th scope="col">Stage</th>${columns}</tr></thead><tbody>${rows.join('')}</tbody></table></div>
${overhead}${diagnostics}</details>`;
  }).join('');
  return `<h2>Read timing breakdown</h2>
<p>Sample counts appear beside each p75. Stages can overlap and their percentiles may come from different trials. Network milestones are relative to page navigation. Apollo result processing includes cache writes and result delivery. Paired deltas use trials with both a control and a timed result.</p>
${tables}`;
}

function renderChart(workload, metric, series, ranges, variantColors) {
  const sizes = [...new Set(series.flatMap(entry => entry.points.map(point => point.nodeCount)))].sort((a, b) => a - b);
  const minLog = Math.log10(sizes[0]);
  const maxLog = Math.log10(sizes.at(-1));
  const maxValue = Math.max(0, ...series.flatMap(entry => entry.points.map(point => point.p75)));
  const x = size => maxLog === minLog ? 360 : 70 + (Math.log10(size) - minLog) / (maxLog - minLog) * 600;
  const y = value => 210 - value / (maxValue || 1) * 170;
  const ticks = [...new Set([sizes[0], ...sizes.filter(value => Number.isInteger(Math.log10(value))), sizes.at(-1)])];
  const xLabels = ticks.map(size => `<text x="${x(size)}" y="231" text-anchor="middle">${size.toLocaleString('en-US')}</text>`).join('');
  const yTicks = maxValue ? [0, 0.25, 0.5, 0.75, 1] : [0];
  const yLabels = yTicks.map(fraction => {
    const value = fraction * maxValue;
    return `<path d="M70 ${y(value)}H670" stroke="#dde3ec"/><text x="64" y="${y(value) + 4}" text-anchor="end">${Number(value.toPrecision(4))}</text>`;
  }).join('');
  const bands = ranges.map(({ lower, upper, variants, status }) => {
    const label = escapeHtml(`${variants.join(' / ')} · ${lower}–${upper} nodes · ${status}`);
    return `<rect class="crossover-band" x="${x(lower)}" y="40" width="${x(upper) - x(lower)}" height="170"><title>${label}</title></rect>`;
  }).join('');
  const marks = series.map(({ variant, points }) => {
    const color = variantColors.get(variant);
    const pointsBySize = new Map(points.map(point => [point.nodeCount, point]));
    let active = false;
    const path = sizes.map(size => {
      const point = pointsBySize.get(size);
      const command = active ? 'L' : 'M';
      active = Boolean(point);
      return point ? `${command}${x(size)},${y(point.p75)}` : '';
    }).join('');
    const dots = points.map(point =>
      `<circle cx="${x(point.nodeCount)}" cy="${y(point.p75)}" r="4" fill="${color}"><title>${escapeHtml(variant)} · ${point.nodeCount} nodes · ${Number(point.p75.toPrecision(5))} · n=${point.count}</title></circle>`,
    ).join('');
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="2"/>${dots}`;
  }).join('');
  const legend = series.map(({ variant }) =>
    `<li><span style="background:${variantColors.get(variant)}"></span>${escapeHtml(variant)}</li>`,
  ).join('');
  const title = escapeHtml(metricLabels[metric] ?? metric);
  return `<section data-metric="${escapeHtml(metric)}"><h3>${title}</h3><svg viewBox="0 0 720 260" role="img" aria-label="${escapeHtml(workload)} · p75 ${title} by node count">${bands}${yLabels}${xLabels}${marks}<text x="370" y="254" text-anchor="middle">Distinct nodes (log scale)</text></svg><ul class="legend">${legend}</ul></section>`;
}

export function renderReport(analysis, { title = 'Hierarchy benchmark results', metadata, timingNodeCount } = {}) {
  const charts = new Map();
  const variantsByWorkload = new Map();
  for (const series of analysis.series) {
    if (!variantsByWorkload.has(series.workload)) variantsByWorkload.set(series.workload, new Set());
    variantsByWorkload.get(series.workload).add(series.variant);
    const key = JSON.stringify([series.workload, series.metric]);
    if (!charts.has(key)) charts.set(key, []);
    charts.get(key).push(series);
  }
  const sections = [...charts].map(([key, series]) => {
    const [workload, metric] = JSON.parse(key);
    const ranges = analysis.crossovers.filter(range => range.workload === workload && range.metric === metric);
    series.sort((a, b) => a.variant.localeCompare(b.variant));
    const variants = [...variantsByWorkload.get(workload)].sort();
    const variantColors = new Map(variants.map((variant, index) => [variant, colors[index % colors.length]]));
    return renderChart(workload, metric, series, ranges, variantColors);
  }).join('');
  const ranges = analysis.crossovers.map(range =>
    `<tr><td>${escapeHtml(range.workload)}</td><td>${escapeHtml(range.variants.join(' / '))}</td><td>${range.lower}–${range.upper}</td><td>${escapeHtml(range.lowerWinner)} → ${escapeHtml(range.upperWinner)}</td><td>${range.status}${range.uncertain.length ? ` (${range.uncertain.join(', ')})` : ''}</td></tr>`,
  ).join('');
  const uncertain = analysis.comparisons.flatMap(({ workload, variants, rankings }) => {
    const sizes = rankings.filter(point => point.winner === null).map(point => point.nodeCount);
    return sizes.length ? [`<tr><td>${escapeHtml(workload)}</td><td>${escapeHtml(variants.join(' / '))}</td><td>${sizes.join(', ')}</td></tr>`] : [];
  }).join('');
  const failures = analysis.failures.map(({ workload, variant, nodeCount, status, error, readTimingEnabled, readTimingRequested }) =>
    `<tr><td>${escapeHtml(workload)}</td><td>${escapeHtml(variant)}</td><td>${nodeCount}</td><td>${
      readTimingEnabled === true || readTimingRequested ? 'Timed' : readTimingEnabled === false ? 'Control' : '—'
    }</td><td>${escapeHtml(status)}</td><td>${escapeHtml(error ?? '')}</td></tr>`,
  ).join('');
  const name = escapeHtml(title);
  const settings = metadata === undefined ? '' :
    `<details><summary>Run settings and environment</summary><pre>${escapeHtml(JSON.stringify(metadata, null, 2))}</pre></details>`;
  const timingLabel = analysis.readTiming?.some(size => size.variants.some(variant => variant.overhead))
    ? ' · Control p75 only' : analysis.readTiming?.length ? ' · Timed reads' : '';
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>
body{font:16px system-ui,sans-serif;color:#1b2940;margin:2rem auto;padding:0 1rem;max-width:76rem;background:#f4f6fa}
h1,h2,h3{line-height:1.2} .charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,30rem),1fr));gap:1rem}
section,table{background:white;border:1px solid #dde3ec;border-radius:.5rem} section{padding:1rem} h3{margin:.25rem 0}
svg{width:100%;font:12px system-ui,sans-serif;fill:#425069} .crossover-band{fill:#8795ad14;stroke:#8795ad44;stroke-dasharray:3 4} .legend{display:flex;flex-wrap:wrap;gap:.5rem 1rem;padding:0;list-style:none}
.legend span{display:inline-block;width:.8rem;height:.8rem;border-radius:50%;margin-right:.4rem}
table{border-spacing:0;width:100%;text-align:left} td,th{padding:.55rem .75rem;border-bottom:1px solid #edf0f4} .scroll,pre{overflow:auto}
.first-rows-comparison caption{text-align:left;font-size:1.5rem;font-weight:700;padding:.75rem 0}
.first-rows-comparison td,.first-rows-comparison thead th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}
</style>
<body><h1>${name}</h1>
<p>Points show the observed 75th percentile for successful trials. A ranking requires non-overlapping, pointwise 95% order-statistic intervals for p75. The intervals are exploratory and pointwise across repeated comparisons. Shaded bands mark crossover brackets between measured sizes. Overlapping brackets are listed individually below.</p>
${settings}
<p>The Event Timing observer uses the 16 ms minimum threshold for regular events and also observes first input. INP is missing when no value is reported during the trial.</p>
${renderFirstRowsComparison(analysis.firstRowsComparison, timingLabel)}
${renderReadTiming(analysis.readTiming, timingNodeCount)}
<div class="charts">${sections}</div>
<h2>Crossover ranges</h2>
<div class="scroll"><table><thead><tr><th>Workload</th><th>Variants</th><th>Node-count range</th><th>Lower p75 at each end</th><th>Status</th></tr></thead><tbody>${ranges || '<tr><td colspan="5">No observed reversals</td></tr>'}</tbody></table></div>
<h2>Uncertain rankings</h2>
<div class="scroll"><table><thead><tr><th>Workload</th><th>Variants</th><th>Node counts</th></tr></thead><tbody>${uncertain || '<tr><td colspan="3">None recorded</td></tr>'}</tbody></table></div>
<h2>Failed trials</h2>
<div class="scroll"><table><thead><tr><th>Workload</th><th>Variant</th><th>Nodes</th><th>Condition</th><th>Status</th><th>Details</th></tr></thead><tbody>${failures || '<tr><td colspan="6">None recorded</td></tr>'}</tbody></table></div>
</body></html>`;
}
