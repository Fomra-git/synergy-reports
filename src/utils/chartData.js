// Chart series from a report's rows. Used by the on-screen charts and the chart images inside Excel files.
export function buildChartData(aoa, xColumn, yColumns, maxItems = 50) {
  if (!aoa || aoa.length < 2) return { data: [], yKeys: [] };
  const headers = aoa[0].map(h => String(h ?? ''));
  const xIdx = headers.findIndex(h => h === xColumn);
  const validY = (yColumns || []).filter(Boolean);
  const yIdxs = validY.map(y => headers.findIndex(h => h === y)).filter(i => i >= 0);
  const yKeys = yIdxs.map(i => headers[i]);
  if (xIdx < 0 || !yIdxs.length) return { data: [], yKeys: [] };
  const data = aoa.slice(1, maxItems + 1).map(row => {
    const label = String(row[xIdx] ?? '').trim().slice(0, 25);
    if (!label) return null;
    const item = { name: label };
    yIdxs.forEach((yi, i) => {
      const n = parseFloat(String(row[yi] ?? '').replace(/,/g, ''));
      item[yKeys[i]] = isNaN(n) ? 0 : n;
    });
    return item;
  }).filter(Boolean);
  return { data, yKeys };
}
