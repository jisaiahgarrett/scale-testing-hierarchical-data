const percentile = 0.75;
const primaryMetric = { read: 'firstRowsMs', import: 'totalImportMs' };
const colors = ['#2159b8', '#a64519', '#167351', '#7244a1', '#a22a63', '#54691a'];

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
    p75: sorted[Math.ceil(percentile * sorted.length) - 1],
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
    const key = JSON.stringify([workload, variant, nodeCount]);
    if (!groups.has(key)) groups.set(key, { workload, variant, nodeCount, attempts: 0, samples: new Map() });
    const group = groups.get(key);
    group.attempts++;
    if (!workloads.has(workload)) workloads.set(workload, { variants: new Set(), sizes: new Set() });
    workloads.get(workload).variants.add(variant);
    workloads.get(workload).sizes.add(nodeCount);

    if (status !== 'ok') {
      failures.push(trial);
      continue;
    }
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
  return { series, comparisons, crossovers: findCrossovers(comparisons), failures };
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

function renderChart(workload, metric, series) {
  const sizes = [...new Set(series.flatMap(entry => entry.points.map(point => point.nodeCount)))].sort((a, b) => a - b);
  const minLog = Math.log10(sizes[0]);
  const maxLog = Math.log10(sizes.at(-1));
  const maxValue = Math.max(0, ...series.flatMap(entry => entry.points.map(point => point.p75)));
  const x = size => maxLog === minLog ? 360 : 70 + (Math.log10(size) - minLog) / (maxLog - minLog) * 600;
  const y = value => 210 - value / (maxValue || 1) * 170;
  const ticks = [...new Set([sizes[0], ...sizes.filter(value => Number.isInteger(Math.log10(value))), sizes.at(-1)])];
  const xLabels = ticks.map(size => `<text x="${x(size)}" y="231" text-anchor="middle">${size.toLocaleString('en-US')}</text>`).join('');
  const yLabels = [0, 0.25, 0.5, 0.75, 1].map(fraction => {
    const value = fraction * maxValue;
    return `<path d="M70 ${y(value)}H670" stroke="#dde3ec"/><text x="64" y="${y(value) + 4}" text-anchor="end">${Number(value.toPrecision(4))}</text>`;
  }).join('');
  const marks = series.map(({ variant, points }, index) => {
    const color = colors[index % colors.length];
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
  const legend = series.map(({ variant }, index) =>
    `<li><span style="background:${colors[index % colors.length]}"></span>${escapeHtml(variant)}</li>`,
  ).join('');
  const title = escapeHtml(`${workload} · ${metric}`);
  return `<section><h3>${title}</h3><svg viewBox="0 0 720 260" role="img" aria-label="${title} by node count">${yLabels}${xLabels}${marks}<text x="370" y="254" text-anchor="middle">Distinct nodes (log scale)</text></svg><ul class="legend">${legend}</ul></section>`;
}

export function renderReport(analysis, { title = 'Hierarchy benchmark results', metadata } = {}) {
  const charts = new Map();
  for (const series of analysis.series) {
    const key = JSON.stringify([series.workload, series.metric]);
    if (!charts.has(key)) charts.set(key, []);
    charts.get(key).push(series);
  }
  const sections = [...charts].map(([key, series]) => renderChart(...JSON.parse(key), series)).join('');
  const ranges = analysis.crossovers.map(range =>
    `<tr><td>${escapeHtml(range.workload)}</td><td>${escapeHtml(range.variants.join(' / '))}</td><td>${range.lower}–${range.upper}</td><td>${escapeHtml(range.lowerWinner)} → ${escapeHtml(range.upperWinner)}</td><td>${range.status}${range.uncertain.length ? ` (${range.uncertain.join(', ')})` : ''}</td></tr>`,
  ).join('');
  const uncertain = analysis.comparisons.flatMap(({ workload, variants, rankings }) => {
    const sizes = rankings.filter(point => point.winner === null).map(point => point.nodeCount);
    return sizes.length ? [`<tr><td>${escapeHtml(workload)}</td><td>${escapeHtml(variants.join(' / '))}</td><td>${sizes.join(', ')}</td></tr>`] : [];
  }).join('');
  const failures = analysis.failures.map(({ workload, variant, nodeCount, status, error }) =>
    `<tr><td>${escapeHtml(workload)}</td><td>${escapeHtml(variant)}</td><td>${nodeCount}</td><td>${escapeHtml(status)}</td><td>${escapeHtml(error ?? '')}</td></tr>`,
  ).join('');
  const name = escapeHtml(title);
  const settings = metadata === undefined ? '' :
    `<details><summary>Run settings and environment</summary><pre>${escapeHtml(JSON.stringify(metadata, null, 2))}</pre></details>`;
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>
body{font:16px system-ui,sans-serif;color:#1b2940;margin:2rem auto;padding:0 1rem;max-width:76rem;background:#f4f6fa}
h1,h2,h3{line-height:1.2} .charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,30rem),1fr));gap:1rem}
section,table{background:white;border:1px solid #dde3ec;border-radius:.5rem} section{padding:1rem} h3{margin:.25rem 0}
svg{width:100%;font:12px system-ui,sans-serif;fill:#425069} .legend{display:flex;flex-wrap:wrap;gap:.5rem 1rem;padding:0;list-style:none}
.legend span{display:inline-block;width:.8rem;height:.8rem;border-radius:50%;margin-right:.4rem}
table{border-spacing:0;width:100%;text-align:left} td,th{padding:.55rem .75rem;border-bottom:1px solid #edf0f4} .scroll,pre{overflow:auto}
</style>
<body><h1>${name}</h1>
<p>Points show the observed 75th percentile for successful trials. A ranking requires non-overlapping, pointwise 95% order-statistic intervals for p75. A reversal brackets observed sizes and does not establish a unique crossing between them.</p>
${settings}
<div class="charts">${sections}</div>
<h2>Crossover ranges</h2>
<div class="scroll"><table><thead><tr><th>Workload</th><th>Variants</th><th>Node-count range</th><th>Lower p75 at each end</th><th>Status</th></tr></thead><tbody>${ranges || '<tr><td colspan="5">No observed reversals</td></tr>'}</tbody></table></div>
<h2>Uncertain rankings</h2>
<div class="scroll"><table><thead><tr><th>Workload</th><th>Variants</th><th>Node counts</th></tr></thead><tbody>${uncertain || '<tr><td colspan="3">None recorded</td></tr>'}</tbody></table></div>
<h2>Failed trials</h2>
<div class="scroll"><table><thead><tr><th>Workload</th><th>Variant</th><th>Nodes</th><th>Status</th><th>Details</th></tr></thead><tbody>${failures || '<tr><td colspan="5">None recorded</td></tr>'}</tbody></table></div>
</body></html>`;
}
