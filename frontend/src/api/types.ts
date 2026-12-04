export type RiskLevel = 0 | 1 | 2 | 3 | 4;
export type RiskKey = "low" | "moderate" | "high" | "severe" | "no_travel";

export interface Place {
  label: string;
  lat: number;
  lon: number;
}

export interface Checkpoint {
  index: number;
  mile: number;
  coverage_mi: number;
  lat: number;
  lon: number;
  eta: string;
  elapsed_s: number;
  wind_mph: number;
  gust_mph: number;
  rain_in_hr: number;
  snow_in_hr: number;
  weather_code: number | null;
  forecast_available: boolean;
  level: RiskLevel;
  score: number;
  drivers: string[];
}

export interface Stop {
  kind: "break" | "rest";
  duration_s: number;
  eta: string;
  mile: number;
  lat: number;
  lon: number;
}

export interface RoutePlan {
  id: string;
  name: string;
  source: string;
  distance_mi: number;
  drive_s: number;
  total_s: number;
  arrival: string;
  geometry: [number, number][];
  risk_segments: { level: RiskLevel; coords: [number, number][] }[];
  /** [lon, lat, seconds since departure] keyframes */
  track: [number, number, number][];
  stops: Stop[];
  checkpoints: Checkpoint[];
  stats: { miles_by_level: Record<RiskKey, number>; avg_risk: number; max_level: RiskLevel };
  rank: number;
  recommended: boolean;
}

export interface DepartureOption {
  offset_h: number;
  departure: string;
  arrival: string;
  route_id: string;
  max_level: RiskLevel;
  avg_risk: number;
  miles: { no_travel: number; severe: number; high: number; moderate: number };
}

export interface DepartureWindow {
  hours: number;
  options: DepartureOption[];
  suggestion: DepartureOption | null;
}

/** Route geometry sent ahead of the scored plan, so the map can draw it while weather loads. */
export interface RoutePreview {
  id: string;
  name: string;
  distance_mi: number;
  geometry: [number, number][];
}

export type PlanStage = "routing" | "routes" | "weather" | "scoring";

export type PlanEvent =
  | { type: "progress"; stage: Exclude<PlanStage, "routes">; points?: number }
  | { type: "routes"; departure: string; forecast_start: string; routes: RoutePreview[] }
  | { type: "result"; plan: PlanResponse }
  | { type: "error"; status: number; detail: string };

export interface PlanResponse {
  departure: string;
  load_lb: number;
  interval_mi: number;
  apply_hos: boolean;
  routing_source: string;
  forecast_start: string;
  routes: RoutePlan[];
  recommendation: { route_id: string; reasons: string[]; warning: string | null; criteria: string[] };
  departure_window: DepartureWindow;
}

export interface PlanRequest {
  origin: Place;
  destination: Place;
  departure: string;
  load_lb: number;
  interval_mi: 10 | 25 | 50;
  apply_hos: boolean;
}

export type HeatLayer = "score" | "wind" | "rain" | "snow";

export interface HeatmapResponse {
  start: string;
  hours: number;
  spacing_km: number;
  /** [dLat, dLon] in degrees: point (lat, lon) sits at lattice cell (lat/dLat, lon/dLon) */
  spacing_deg: [number, number];
  points: [number, number][];
  /** Flat, point-major: value of point k at hour h is series[layer][k * hours + h] */
  series: Record<HeatLayer, Float32Array>;
}

export interface Bands {
  unit: string;
  moderate: number;
  high: number;
  severe: number;
  no_travel: number;
  no_travel_inclusive: boolean;
}

export interface RiskRules {
  levels: { value: RiskLevel; key: RiskKey; label: string }[];
  wind: Bands;
  rain: Bands;
  snow: Bands;
  load_rules: { wind_mph: [number, number | null]; load_over_lb: number; level: RiskKey }[];
}
