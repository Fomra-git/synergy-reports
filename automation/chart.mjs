// Draws a report's chart as a PNG on the office PC (the app itself draws it on a browser canvas).
import { Resvg } from '@resvg/resvg-js';
import { chartConfigToSvg } from '../src/utils/chartToImage.js';

export async function renderChart(config, aoa) {
  const chart = chartConfigToSvg(config, aoa);
  if (!chart) return null;
  const image = new Resvg(chart.svg, {
    background: chart.background,
    fitTo: { mode: 'zoom', value: 2 },
    font: { loadSystemFonts: true, defaultFontFamily: 'Segoe UI', sansSerifFamily: 'Segoe UI' },
  });
  return image.render().asPng();
}
