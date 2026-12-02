export const rankingPercentile = 0.75;

export function nearestRankP75(sortedValues) {
  return sortedValues[Math.ceil(sortedValues.length * rankingPercentile) - 1] ?? null;
}
