import { describe, expect, it } from "vitest";
import type { Bands, HeatmapResponse } from "../api/types";
import { decodeHeatmap } from "./heatCodec";
import { buildRaster, paint, pointAt, valuesAt } from "./heatGrid";
import { bandScore, SCORE_LUT } from "./risk";
import { positionAt } from "./track";

const WIND: Bands = { unit: "mph", moderate: 25, high: 35, severe: 45, no_travel: 55, no_travel_inclusive: true };
const RAIN: Bands = { unit: "in/hr", moderate: 0.1, high: 0.25, severe: 0.5, no_travel: 1, no_travel_inclusive: false };

describe("bandScore mirrors the backend banding", () => {
  it.each([
    [24.9, 0], [25, 1], [34.9, 1], [35, 2], [45, 3], [54.9, 3], [55, 4],
  ])("wind %s mph → level %s", (v, level) => expect(Math.floor(bandScore(v, WIND))).toBe(level));
  it("rain at exactly 1.00 is Severe, above is No Travel", () => {
    expect(Math.floor(bandScore(1.0, RAIN))).toBe(3);
    expect(bandScore(1.01, RAIN)).toBe(4);
  });
});

describe("SCORE_LUT", () => {
  it("uses each level's own colour in the middle of its band", () => {
    const at = (s: number) => Array.from(SCORE_LUT.slice(Math.round((s / 4) * 255) * 4, Math.round((s / 4) * 255) * 4 + 3));
    expect(at(2.3)).toEqual([0xf0, 0x78, 0x18]); // High = orange
    expect(at(3.3)).toEqual([0xdc, 0x26, 0x26]); // Severe = red
  });
});

describe("positionAt", () => {
  const track: [number, number, number][] = [[0, 0, 0], [1, 0, 100], [1, 0, 200], [2, 0, 300]];
  it("interpolates and clamps", () => {
    expect(positionAt(track, -5)).toEqual([0, 0]);
    expect(positionAt(track, 50)).toEqual([0.5, 0]);
    expect(positionAt(track, 150)).toEqual([1, 0]); // waiting at a stop
    expect(positionAt(track, 250)).toEqual([1.5, 0]);
    expect(positionAt(track, 999)).toEqual([2, 0]);
  });
});

function lattice(): HeatmapResponse {
  const d = 0.25;
  const points: [number, number][] = [];
  const score: number[] = [];
  for (let i = 140; i <= 160; i++) for (let j = -400; j <= -380; j++) {
    points.push([j * d, i * d]);
    score.push(j < -390 ? 0.5 : 3.5, 2); // west Low / east Severe at hour 0; all High at hour 1
  }
  const zeros = new Float32Array(score.length);
  return { start: "", hours: 2, spacing_km: 27, spacing_deg: [d, d], points, series: { score: Float32Array.from(score), wind: zeros, rain: zeros, snow: zeros } };
}

describe("decodeHeatmap", () => {
  it("reads the backend binary layout", () => {
    const header = { start: "2026-12-04T10:00:00+00:00", hours: 2, spacing_km: 20, spacing_deg: [0.2, 0.25], count: 2,
      layers: [{ key: "score", scale: 63 }, { key: "wind", scale: 2 }, { key: "rain", scale: 100 }, { key: "snow", scale: 50 }] };
    let head = new TextEncoder().encode(JSON.stringify(header));
    const padded = new Uint8Array(Math.ceil(head.length / 4) * 4).fill(32);
    padded.set(head);
    head = padded;
    const buf = new ArrayBuffer(8 + head.length + 2 * 8 + 4 * 2 * 2);
    const u8 = new Uint8Array(buf);
    u8.set([81, 82, 72, 49]); // "QRH1"
    new DataView(buf).setUint32(4, head.length, true);
    u8.set(head, 8);
    let o = 8 + head.length;
    new Float32Array(buf, o, 4).set([-100, 35, -99.75, 35.2]);
    o += 16;
    u8.set([63 * 2 + 31, 252, 0, 63], o); // score: 2.49, 4.0 | 0, 1.0
    u8.set([50, 51, 0, 0], o + 4); // wind: 25, 25.5 mph
    const data = decodeHeatmap(buf);
    expect(data.points[1][0]).toBeCloseTo(-99.75);
    expect(data.series.score[0]).toBeCloseTo(2.49, 2);
    expect(data.series.score[1]).toBe(4);
    expect(data.series.wind[1]).toBe(25.5);
    expect(Math.floor(data.series.score[0])).toBe(2);
  });
});

describe("heat raster", () => {
  const data = lattice();
  const raster = buildRaster(data);

  it("covers the lattice plus a one-cell margin", () => {
    const [[west, north], , [east, south]] = raster.coordinates;
    expect(west).toBeCloseTo(-401 * 0.25);
    expect(east).toBeCloseTo(-379 * 0.25);
    expect(north).toBeCloseTo(161 * 0.25);
    expect(south).toBeCloseTo(139 * 0.25);
  });

  it("finds the nearest lattice point", () => {
    const k = pointAt(raster, -395 * 0.25 + 0.05, 150 * 0.25 - 0.05);
    expect(data.points[k]).toEqual([-395 * 0.25, 150 * 0.25]);
    expect(pointAt(raster, 0, 0)).toBe(-1);
  });

  it("interpolates between hours", () => {
    expect(valuesAt(data, "score", 0.5)[0]).toBeCloseTo((0.5 + 2) / 2);
  });

  it("paints west low-risk and east severe at hour 0", () => {
    const img = new Uint8ClampedArray(raster.width * raster.height * 4);
    paint(raster, data, "score", 0, null, img);
    const px = (fx: number) => {
      const o = (Math.floor(raster.height / 2) * raster.width + Math.floor(raster.width * fx)) * 4;
      return [img[o], img[o + 1], img[o + 2], img[o + 3]];
    };
    expect(px(0.2)[1]).toBeGreaterThan(px(0.2)[0]); // green-dominant
    expect(px(0.8)[0]).toBeGreaterThan(200); // red
    expect(px(0.8)[3]).toBeGreaterThan(px(0.2)[3]); // severe is more opaque than low
    expect(img[3]).toBe(0); // corner margin is transparent
  });
});
