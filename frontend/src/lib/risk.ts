import type { Bands, HeatLayer, RiskLevel } from "../api/types";

export const RISK_LABELS = ["Low", "Moderate", "High", "Severe", "No Travel"] as const;
export const RISK_COLORS = ["#22a06b", "#e9b300", "#f07818", "#dc2626", "#7c3aed"] as const;

export const riskColor = (level: RiskLevel | number) => RISK_COLORS[Math.max(0, Math.min(4, Math.floor(level)))];
export const riskLabel = (level: RiskLevel | number) => RISK_LABELS[Math.max(0, Math.min(4, Math.floor(level)))];

/** Same banding as the backend (bands come from /api/rules): continuous 0–4, floor = level. */
export function bandScore(value: number, b: Bands): number {
  if (value > b.no_travel || (b.no_travel_inclusive && value === b.no_travel)) return 4;
  const edges = [0, b.moderate, b.high, b.severe, b.no_travel];
  let level = 0;
  for (let i = 1; i <= 3; i++) if (value >= edges[i]) level = i;
  const lo = edges[level];
  const hi = edges[level + 1];
  return level + Math.min(Math.max((value - lo) / (hi - lo), 0), 0.999);
}

const hexToRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/**
 * RGBA lookup table over score 0–4 (256 steps). Colours stay on their level's colour for most of
 * the band and blend only near the boundary, so levels read clearly but transitions look smooth.
 * Low is drawn faintly so the corridor is visible without shouting.
 */
export const SCORE_LUT: Uint8ClampedArray = (() => {
  const rgb = RISK_COLORS.map(hexToRgb);
  const lut = new Uint8ClampedArray(256 * 4);
  for (let k = 0; k < 256; k++) {
    const s = (k / 255) * 4;
    const level = Math.min(3, Math.floor(s));
    const frac = s - level;
    const t = frac < 0.75 ? 0 : (frac - 0.75) / 0.25;
    const ease = t * t * (3 - 2 * t);
    const a = rgb[level];
    const b = rgb[level + 1];
    lut[k * 4] = a[0] + (b[0] - a[0]) * ease;
    lut[k * 4 + 1] = a[1] + (b[1] - a[1]) * ease;
    lut[k * 4 + 2] = a[2] + (b[2] - a[2]) * ease;
    const alpha = s < 1 ? 0.16 + 0.3 * s : 0.62 + 0.06 * Math.min(s - 1, 3);
    lut[k * 4 + 3] = Math.round(alpha * 255);
  }
  return lut;
})();

export const HEAT_LAYERS: { key: HeatLayer; label: string; unit: string }[] = [
  { key: "score", label: "Risk", unit: "" },
  { key: "wind", label: "Wind", unit: "mph" },
  { key: "rain", label: "Rain", unit: "in/hr" },
  { key: "snow", label: "Snow", unit: "in/hr" },
];

const WMO: Record<number, string> = {
  0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Freezing fog",
  51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
  61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
  71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains", 80: "Rain showers",
  81: "Rain showers", 82: "Violent showers", 85: "Snow showers", 86: "Heavy snow showers",
  95: "Thunderstorm", 96: "Thunderstorm, hail", 99: "Thunderstorm, hail",
};
export const weatherText = (code: number | null) => (code == null ? "—" : (WMO[code] ?? `Code ${code}`));
