import type { Bands, HeatLayer, HeatmapResponse } from "../api/types";
import { bandScore, SCORE_LUT } from "./risk";

/**
 * Corridor heatmap as a raster texture.
 *
 * The backend returns forecast points on a regular lat/lon lattice. We render them as an image
 * laid over the map (a MapLibre canvas source). Two details make it accurate and cheap:
 *
 * 1. Rows are spaced evenly in *Web-Mercator y*, not latitude, because the map stretches the image
 *    linearly between its corners in Mercator space. (Spacing rows by latitude would shift features
 *    by tens of km over a multi-state corridor.)
 * 2. Each pixel's four surrounding lattice cells and bilinear weights are computed once per dataset.
 *    A frame (slider move) is then just "interpolate each point between two hours → per-pixel
 *    weighted sum → colour lookup": ~1 ms for a 400×300 texture, so scrubbing stays at 60 fps.
 *
 * Pixels whose neighbouring cells are missing fade out, giving the corridor soft edges.
 */
export interface HeatRaster {
  width: number;
  height: number;
  /** top-left, top-right, bottom-right, bottom-left as [lon, lat] */
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
  pixelCells: Int32Array; // 4 per pixel: point index or -1
  pixelWeights: Float32Array; // 4 per pixel
  dLat: number;
  dLon: number;
  iMin: number;
  jMin: number;
  cols: number;
  rows: number;
  cellToPoint: Int32Array;
}

const DEG = Math.PI / 180;
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2));
const latFromMercY = (y: number) => Math.atan(Math.sinh(y)) / DEG;

export function buildRaster(data: HeatmapResponse, pxPerCell = 6, maxSide = 512): HeatRaster {
  const [dLat, dLon] = data.spacing_deg;
  const ij = data.points.map(([lon, lat]) => [Math.round(lat / dLat), Math.round(lon / dLon)]);
  let iMin = Infinity, iMax = -Infinity, jMin = Infinity, jMax = -Infinity;
  for (const [i, j] of ij) {
    iMin = Math.min(iMin, i); iMax = Math.max(iMax, i);
    jMin = Math.min(jMin, j); jMax = Math.max(jMax, j);
  }
  // one empty cell of margin on every side so the corridor edge can fade out
  iMin -= 1; iMax += 1; jMin -= 1; jMax += 1;
  const rows = iMax - iMin + 1;
  const cols = jMax - jMin + 1;
  const cellToPoint = new Int32Array(rows * cols).fill(-1);
  ij.forEach(([i, j], k) => (cellToPoint[(i - iMin) * cols + (j - jMin)] = k));

  const west = jMin * dLon, east = jMax * dLon;
  const south = iMin * dLat, north = iMax * dLat;
  const yTop = mercY(north), yBottom = mercY(south);
  const width = Math.max(16, Math.min(maxSide, Math.round((cols - 1) * pxPerCell)));
  const aspect = (yTop - yBottom) / ((east - west) * DEG);
  const height = Math.max(16, Math.min(maxSide, Math.round(width * aspect)));

  const pixelCells = new Int32Array(width * height * 4);
  const pixelWeights = new Float32Array(width * height * 4);
  const cell = (i: number, j: number) =>
    i < iMin || i > iMax || j < jMin || j > jMax ? -1 : cellToPoint[(i - iMin) * cols + (j - jMin)];

  for (let py = 0; py < height; py++) {
    const lat = latFromMercY(yTop - ((py + 0.5) / height) * (yTop - yBottom));
    const gi = lat / dLat;
    const i0 = Math.floor(gi);
    const fi = gi - i0;
    for (let px = 0; px < width; px++) {
      const lon = west + ((px + 0.5) / width) * (east - west);
      const gj = lon / dLon;
      const j0 = Math.floor(gj);
      const fj = gj - j0;
      const o = (py * width + px) * 4;
      pixelCells[o] = cell(i0, j0);
      pixelCells[o + 1] = cell(i0, j0 + 1);
      pixelCells[o + 2] = cell(i0 + 1, j0);
      pixelCells[o + 3] = cell(i0 + 1, j0 + 1);
      pixelWeights[o] = (1 - fi) * (1 - fj);
      pixelWeights[o + 1] = (1 - fi) * fj;
      pixelWeights[o + 2] = fi * (1 - fj);
      pixelWeights[o + 3] = fi * fj;
    }
  }
  return {
    width, height, pixelCells, pixelWeights, dLat, dLon, iMin, jMin, cols, rows, cellToPoint,
    coordinates: [[west, north], [east, north], [east, south], [west, south]],
  };
}

/** Per-point value at fractional hour `hour` (linear between the two neighbouring hours). */
export function valuesAt(data: HeatmapResponse, layer: HeatLayer, hour: number, out?: Float32Array): Float32Array {
  const series = data.series[layer];
  const n = data.points.length;
  const H = data.hours;
  const values = out ?? new Float32Array(n);
  const h0 = Math.max(0, Math.min(H - 1, Math.floor(hour)));
  const h1 = Math.min(H - 1, h0 + 1);
  const f = Math.max(0, Math.min(1, hour - h0));
  for (let k = 0, o = 0; k < n; k++, o += H) {
    const a = series[o + h0];
    values[k] = a + (series[o + h1] - a) * f;
  }
  return values;
}

/** Paint one frame into `image` (RGBA, raster.width × raster.height). */
export function paint(
  raster: HeatRaster,
  data: HeatmapResponse,
  layer: HeatLayer,
  hour: number,
  bands: Bands | null,
  image: Uint8ClampedArray,
  scratch?: Float32Array,
): void {
  const values = valuesAt(data, layer, hour, scratch);
  if (layer !== "score" && bands) {
    for (let k = 0; k < values.length; k++) values[k] = bandScore(values[k], bands);
  }
  const { pixelCells: cells, pixelWeights: weights } = raster;
  const pixels = raster.width * raster.height;
  for (let p = 0; p < pixels; p++) {
    const o = p * 4;
    let sum = 0;
    let wsum = 0;
    for (let c = 0; c < 4; c++) {
      const k = cells[o + c];
      if (k >= 0) {
        const w = weights[o + c];
        sum += w * values[k];
        wsum += w;
      }
    }
    if (wsum < 0.02) {
      image[o + 3] = 0;
      continue;
    }
    const s = sum / wsum;
    const lut = Math.min(255, Math.max(0, Math.round((s / 4) * 255))) * 4;
    const edge = wsum >= 0.6 ? 1 : wsum / 0.6; // soft corridor edge
    image[o] = SCORE_LUT[lut];
    image[o + 1] = SCORE_LUT[lut + 1];
    image[o + 2] = SCORE_LUT[lut + 2];
    image[o + 3] = SCORE_LUT[lut + 3] * edge * edge;
  }
}

/** Index of the lattice point nearest to (lon, lat), or -1 outside the corridor. */
export function pointAt(raster: HeatRaster, lon: number, lat: number): number {
  const i = Math.round(lat / raster.dLat) - raster.iMin;
  const j = Math.round(lon / raster.dLon) - raster.jMin;
  if (i < 0 || j < 0 || i >= raster.rows || j >= raster.cols) return -1;
  return raster.cellToPoint[i * raster.cols + j];
}
