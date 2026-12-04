import type { HeatLayer, HeatmapResponse } from "../api/types";

/**
 * Decoder for the binary heatmap (see backend services/heatmap.py `encode_binary`):
 *   "QRH1" | uint32 header length | header JSON | float32[count·2] lon,lat | uint8[count·hours] per layer
 * value = byte / scale, with each layer's scale carried in the header.
 */
interface Header {
  start: string;
  hours: number;
  spacing_km: number;
  spacing_deg: [number, number];
  count: number;
  layers: { key: HeatLayer; scale: number }[];
}

export function decodeHeatmap(buf: ArrayBuffer): HeatmapResponse {
  const view = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== "QRH1") throw new Error("Unexpected heatmap format");
  const headLen = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, headLen))) as Header;
  const { count, hours } = header;

  let offset = 8 + headLen;
  const coords = new Float32Array(buf, offset, count * 2);
  const points: [number, number][] = Array.from({ length: count }, (_, k) => [coords[2 * k], coords[2 * k + 1]]);
  offset += count * 8;

  const series = {} as Record<HeatLayer, Float32Array>;
  for (const { key, scale } of header.layers) {
    const bytes = new Uint8Array(buf, offset, count * hours);
    const values = new Float32Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) values[i] = bytes[i] / scale;
    series[key] = values;
    offset += count * hours;
  }
  return { start: header.start, hours, spacing_km: header.spacing_km, spacing_deg: header.spacing_deg, points, series };
}
