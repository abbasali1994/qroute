import maplibregl, { type CanvasSource, type GeoJSONSource, type Map as MLMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { Bands, HeatLayer, HeatmapResponse, Place, PlanResponse, RoutePreview } from "../api/types";
import { fmtTime } from "../lib/format";
import { buildRaster, paint, pointAt, type HeatRaster } from "../lib/heatGrid";
import { RISK_COLORS, riskLabel, weatherText } from "../lib/risk";
import { positionAt } from "../lib/track";
import { ROUTE_COLORS } from "./routeColors";

const STYLE_URL = "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";
const US_CENTER: [number, number] = [-97, 38.5];
const DRAW_IN_MS = 900;
const riskColorExpr = ["match", ["get", "level"], 0, RISK_COLORS[0], 1, RISK_COLORS[1], 2, RISK_COLORS[2], 3, RISK_COLORS[3], RISK_COLORS[4]];
const sel = (on: number, off: number) => ["case", ["get", "selected"], on, off];
const dimmable = (normal: unknown, dimmed: number) => ["case", ["get", "dim"], dimmed, normal];
const DETAIL_LAYERS = ["segments", "checkpoints", "stops"];

export interface MapFocus {
  routeId: string;
  index: number;
  nonce: number;
}

interface Props {
  plan: PlanResponse | null;
  /** Routes known before the plan is scored (streamed); drawn instead of `plan` while set. */
  preview: RoutePreview[] | null;
  selectedId: string | null;
  hoveredId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  origin: Place | null;
  destination: Place | null;
  heat: HeatmapResponse | null;
  heatLayer: HeatLayer;
  showHeat: boolean;
  bands: Record<"wind" | "rain" | "snow", Bands> | null;
  /** hours since heat/forecast start (fractional) */
  hour: number;
  forecastStart: string | null;
  focus: MapFocus | null;
}

type FC = GeoJSON.FeatureCollection;
type Feature = GeoJSON.Feature;
const empty: FC = { type: "FeatureCollection", features: [] };
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const geometryKey = (routes: { geometry: [number, number][] }[]) =>
  routes.map((r) => `${r.geometry.length}:${r.geometry[0]}:${r.geometry[r.geometry.length - 1]}`).join("|");

export function MapView(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const readyRef = useRef(false);
  const propsRef = useRef(props);
  propsRef.current = props;

  const heatRef = useRef<{ raster: HeatRaster; canvas: HTMLCanvasElement; image: ImageData; scratch: Float32Array } | null>(null);
  const pauseTimer = useRef<number>(0);
  const truckMarkers = useRef<maplibregl.Marker[]>([]);
  const badgeMarkers = useRef<maplibregl.Marker[]>([]);
  const endpointMarkers = useRef<maplibregl.Marker[]>([]);
  const dataCache = useRef<Record<"routes" | "segments" | "checkpoints" | "stops", Feature[]> | null>(null);
  const drawnKey = useRef("");
  const animating = useRef(0); // rAF id while the draw-in runs
  const popup = useRef(new maplibregl.Popup({ closeButton: false, closeOnClick: false, maxWidth: "280px", offset: 10 }));

  // ---------- map bootstrap ----------
  useEffect(() => {
    const map = new maplibregl.Map({
      container: container.current!,
      style: STYLE_URL,
      center: US_CENTER,
      zoom: 3.6,
      attributionControl: { compact: true },
      fadeDuration: 0,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "top-right");

    map.on("load", () => {
      const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
      // Heat goes under the basemap labels; everything we draw goes on top.
      map.addLayer({ id: "heat-anchor", type: "background", paint: { "background-opacity": 0 } }, firstSymbol);
      for (const id of ["routes", "segments", "checkpoints", "stops"]) map.addSource(id, { type: "geojson", data: empty });

      const round = { "line-join": "round", "line-cap": "round" } as const;
      map.addLayer({ id: "route-casing", type: "line", source: "routes", layout: round,
        paint: { "line-color": "#ffffff", "line-width": sel(15, 10) as never, "line-opacity": dimmable(0.95, 0.3) as never } });
      // Route identity (A/B/C colour) as a border around the risk-coloured centre line.
      map.addLayer({ id: "route-identity", type: "line", source: "routes", layout: round,
        paint: { "line-color": ["get", "color"], "line-width": sel(11, 7) as never, "line-opacity": dimmable(sel(0.95, 0.7), 0.12) as never } });
      map.addLayer({ id: "segments", type: "line", source: "segments", layout: round,
        paint: { "line-color": riskColorExpr as never, "line-width": sel(5, 3) as never, "line-opacity": dimmable(1, 0.2) as never } });
      map.addLayer({ id: "route-hit", type: "line", source: "routes", paint: { "line-color": "#000", "line-width": 18, "line-opacity": 0 } });
      map.addLayer({ id: "checkpoints", type: "circle", source: "checkpoints",
        paint: {
          "circle-color": riskColorExpr as never,
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, sel(4.5, 2.5), 9, sel(8, 4.5)] as never,
          "circle-stroke-color": "#fff",
          "circle-stroke-width": sel(1.8, 1) as never,
          "circle-opacity": dimmable(sel(1, 0.7), 0.15) as never,
          "circle-stroke-opacity": dimmable(sel(1, 0.7), 0.15) as never,
        } });
      map.addLayer({ id: "stops", type: "circle", source: "stops", filter: ["get", "selected"],
        paint: { "circle-color": "#0f3d4c", "circle-radius": 6, "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });

      wireInteractions(map);
      readyRef.current = true;
      syncRoutes();
      syncHeat();
      syncTime();
    });
    return () => {
      readyRef.current = false;
      cancelAnimationFrame(animating.current);
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- interactions ----------
  function wireInteractions(map: MLMap) {
    map.on("click", "route-hit", (e) => {
      const id = e.features?.[0]?.properties?.id;
      if (id) propsRef.current.onSelect(id);
    });
    map.on("mousemove", "route-hit", (e) => {
      map.getCanvas().style.cursor = "pointer";
      const id = e.features?.[0]?.properties?.id ?? null;
      if (id !== propsRef.current.hoveredId) propsRef.current.onHover(id);
    });
    map.on("mouseleave", "route-hit", () => {
      map.getCanvas().style.cursor = "";
      propsRef.current.onHover(null);
    });

    let raf = 0;
    map.on("mousemove", (e) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => hover(map, e.point, e.lngLat));
    });
    map.on("mouseout", () => popup.current.remove());
  }

  function hover(map: MLMap, point: maplibregl.Point, lngLat: maplibregl.LngLat) {
    const hit = map.queryRenderedFeatures(point, { layers: ["checkpoints", "stops"] })[0];
    const { plan } = propsRef.current;
    if (hit && plan) {
      const p = hit.properties as Record<string, string | number>;
      const route = plan.routes.find((r) => r.id === p.route);
      if (hit.layer.id === "stops" && route) {
        const s = route.stops[Number(p.index)];
        popup.current.setLngLat([s.lon, s.lat]).setHTML(stopHtml(route.id, s)).addTo(map);
        return;
      }
      const cp = route?.checkpoints[Number(p.index)];
      if (route && cp) {
        popup.current.setLngLat([cp.lon, cp.lat]).setHTML(checkpointHtml(route.id, cp)).addTo(map);
        return;
      }
    }
    const heat = heatRef.current;
    const { heat: data, showHeat, hour, forecastStart } = propsRef.current;
    if (heat && data && showHeat && forecastStart) {
      const k = pointAt(heat.raster, lngLat.lng, lngLat.lat);
      if (k >= 0) {
        const h = Math.round(hour);
        const at = new Date(new Date(forecastStart).getTime() + h * 3600_000);
        popup.current.setLngLat(lngLat).setHTML(heatHtml(data, k, h, at)).addTo(map);
        return;
      }
    }
    popup.current.remove();
  }

  // ---------- plan / preview → sources ----------
  function syncRoutes() {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const { plan, preview, origin, destination } = propsRef.current;
    const shown: { id: string; name: string; geometry: [number, number][] }[] = preview ?? plan?.routes ?? [];

    const routes: Feature[] = shown.map((r) => ({
      type: "Feature",
      properties: { id: r.id, color: ROUTE_COLORS[r.id] },
      geometry: { type: "LineString", coordinates: r.geometry },
    }));
    const segments: Feature[] = [];
    const checkpoints: Feature[] = [];
    const stops: Feature[] = [];
    if (!preview) {
      plan?.routes.forEach((r) => {
        r.risk_segments.forEach((s) =>
          segments.push({ type: "Feature", properties: { route: r.id, level: s.level }, geometry: { type: "LineString", coordinates: s.coords } }),
        );
        r.checkpoints.forEach((c) =>
          checkpoints.push({ type: "Feature", properties: { route: r.id, index: c.index, level: c.level }, geometry: { type: "Point", coordinates: [c.lon, c.lat] } }),
        );
        r.stops.forEach((s, i) =>
          stops.push({ type: "Feature", properties: { route: r.id, index: i, kind: s.kind }, geometry: { type: "Point", coordinates: [s.lon, s.lat] } }),
        );
      });
    }
    dataCache.current = { routes, segments, checkpoints, stops };
    syncMarkers(map, shown);

    // New geometry (new trip, not just a re-score): fit the camera and draw the routes in.
    const key = geometryKey(shown);
    if (key && key !== drawnKey.current) {
      drawnKey.current = key;
      fitTo(map, shown);
      if (!reducedMotion()) drawIn(map);
    } else if (!shown.length) {
      drawnKey.current = "";
      const bounds = new maplibregl.LngLatBounds();
      [origin, destination].forEach((p) => p && bounds.extend([p.lon, p.lat]));
      if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 120, maxZoom: 8, duration: 600 });
    }
    syncSelection();
  }

  function fitTo(map: MLMap, shown: { geometry: [number, number][] }[]) {
    const bounds = new maplibregl.LngLatBounds();
    shown.forEach((r) => r.geometry.forEach((c) => bounds.extend(c)));
    const wide = window.innerWidth > 900;
    // Leave room for the legend (top-left) and the time panel (bottom) so nothing hides the route.
    map.fitBounds(bounds, {
      padding: wide ? { top: 50, bottom: 250, left: 230, right: 70 } : { top: 40, bottom: 230, left: 30, right: 30 },
      maxZoom: 9,
      duration: 800,
    });
  }

  /** Reveal each route from origin to destination, then show risk segments and checkpoints. */
  function drawIn(map: MLMap) {
    cancelAnimationFrame(animating.current);
    const routes = dataCache.current?.routes ?? [];
    const lengths = routes.map((f) => cumulative((f.geometry as GeoJSON.LineString).coordinates as [number, number][]));
    DETAIL_LAYERS.forEach((l) => map.setLayoutProperty(l, "visibility", "none"));
    const t0 = performance.now();
    const frame = (now: number) => {
      const t = Math.min(1, (now - t0) / DRAW_IN_MS);
      const eased = 1 - (1 - t) ** 3;
      const partial = routes.map((f, i) => ({
        ...f,
        properties: decorate(f.properties, "id"),
        geometry: { type: "LineString", coordinates: sliceByFraction((f.geometry as GeoJSON.LineString).coordinates as [number, number][], lengths[i], eased) },
      })) as Feature[];
      (map.getSource("routes") as GeoJSONSource).setData({ type: "FeatureCollection", features: ordered(partial) });
      if (t < 1) {
        animating.current = requestAnimationFrame(frame);
      } else {
        animating.current = 0;
        DETAIL_LAYERS.forEach((l) => map.setLayoutProperty(l, "visibility", "visible"));
        syncSelection();
      }
    };
    animating.current = requestAnimationFrame(frame);
  }

  function decorate(props: GeoJSON.GeoJsonProperties, key: string) {
    const { selectedId, hoveredId } = propsRef.current;
    const id = props?.[key];
    return { ...props, selected: id === selectedId, dim: hoveredId != null && id !== hoveredId };
  }

  function ordered(features: Feature[]) {
    // selected, then hovered, draw last so they sit on top
    const weight = (f: Feature) => (f.properties?.selected ? 1 : 0) + (f.properties?.dim === false && propsRef.current.hoveredId ? 2 : 0);
    return [...features].sort((a, b) => weight(a) - weight(b));
  }

  function syncSelection() {
    const map = mapRef.current;
    const data = dataCache.current;
    if (!map || !readyRef.current || !data) return;
    const mark = (features: Feature[], key: string): FC => ({
      type: "FeatureCollection",
      features: ordered(features.map((f) => ({ ...f, properties: decorate(f.properties, key) }))),
    });
    if (!animating.current) (map.getSource("routes") as GeoJSONSource).setData(mark(data.routes, "id"));
    (map.getSource("segments") as GeoJSONSource).setData(mark(data.segments, "route"));
    (map.getSource("checkpoints") as GeoJSONSource).setData(mark(data.checkpoints, "route"));
    (map.getSource("stops") as GeoJSONSource).setData(mark(data.stops, "route"));
    const { selectedId, hoveredId } = propsRef.current;
    badgeMarkers.current.forEach((m) => {
      const id = m.getElement().dataset.route;
      m.getElement().classList.toggle("is-selected", id === selectedId);
      m.getElement().classList.toggle("is-dim", hoveredId != null && id !== hoveredId);
    });
    truckMarkers.current.forEach((m) => m.getElement().classList.toggle("is-selected", m.getElement().dataset.route === selectedId));
    syncTime();
  }

  function syncMarkers(map: MLMap, shown: { id: string; name: string; geometry: [number, number][] }[]) {
    const { plan, origin, destination } = propsRef.current;
    badgeMarkers.current.forEach((m) => m.remove());
    truckMarkers.current.forEach((m) => m.remove());
    badgeMarkers.current = [];
    truckMarkers.current = [];
    shown.forEach((r, i) => {
      const full = plan?.routes.find((p) => p.id === r.id);
      const recommended = !propsRef.current.preview && full?.recommended;
      const mid = r.geometry[Math.floor(r.geometry.length * (0.4 + 0.15 * i)) % r.geometry.length];
      const badge = el("button", `route-badge${recommended ? " is-recommended" : ""}`, `${recommended ? "★ " : ""}${r.id}`);
      badge.dataset.route = r.id;
      badge.style.setProperty("--route", ROUTE_COLORS[r.id]);
      badge.title = `Route ${r.id} ${r.name}`;
      badge.onclick = (ev) => {
        ev.stopPropagation();
        propsRef.current.onSelect(r.id);
      };
      badge.onmouseenter = () => propsRef.current.onHover(r.id);
      badge.onmouseleave = () => propsRef.current.onHover(null);
      badgeMarkers.current.push(new maplibregl.Marker({ element: badge }).setLngLat(mid).addTo(map));
      if (full && !propsRef.current.preview) {
        const truck = el("div", "truck-marker", r.id);
        truck.dataset.route = r.id;
        truck.style.setProperty("--route", ROUTE_COLORS[r.id]);
        truckMarkers.current.push(new maplibregl.Marker({ element: truck }).setLngLat(full.track[0] as never).addTo(map));
      }
    });
    endpointMarkers.current.forEach((m) => m.remove());
    endpointMarkers.current = [];
    for (const [place, cls] of [[origin, "endpoint origin"], [destination, "endpoint destination"]] as const) {
      if (place) endpointMarkers.current.push(new maplibregl.Marker({ element: el("div", cls, "") }).setLngLat([place.lon, place.lat]).addTo(map));
    }
  }

  // ---------- heatmap ----------
  function syncHeat() {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const { heat } = propsRef.current;
    if (map.getLayer("heat")) map.removeLayer("heat");
    if (map.getSource("heat")) map.removeSource("heat");
    heatRef.current = null;
    if (!heat || heat.points.length === 0) return;

    const raster = buildRaster(heat);
    const canvas = document.createElement("canvas");
    canvas.width = raster.width;
    canvas.height = raster.height;
    const image = new ImageData(raster.width, raster.height);
    heatRef.current = { raster, canvas, image, scratch: new Float32Array(heat.points.length) };
    drawHeatFrame();
    map.addSource("heat", { type: "canvas", canvas, coordinates: raster.coordinates, animate: false });
    map.addLayer(
      { id: "heat", type: "raster", source: "heat", paint: { "raster-resampling": "linear", "raster-fade-duration": 0, "raster-opacity": 0.9 } },
      "heat-anchor",
    );
    syncHeatVisibility();
  }

  function drawHeatFrame() {
    const h = heatRef.current;
    const { heat, heatLayer, hour, bands } = propsRef.current;
    if (!h || !heat) return;
    const layerBands = heatLayer === "score" || !bands ? null : bands[heatLayer];
    paint(h.raster, heat, heatLayer, hour, layerBands, h.image.data, h.scratch);
    h.canvas.getContext("2d")!.putImageData(h.image, 0, 0);
    // A paused canvas source doesn't re-upload its texture; play briefly to push the new frame.
    const src = mapRef.current?.getSource("heat") as CanvasSource | undefined;
    if (src) {
      src.play();
      window.clearTimeout(pauseTimer.current);
      pauseTimer.current = window.setTimeout(() => src.pause(), 120);
    }
  }

  function syncHeatVisibility() {
    const map = mapRef.current;
    if (map?.getLayer("heat")) map.setLayoutProperty("heat", "visibility", propsRef.current.showHeat ? "visible" : "none");
  }

  // ---------- time (slider) ----------
  function syncTime() {
    const { plan, preview, hour, forecastStart, selectedId } = propsRef.current;
    drawHeatFrame();
    if (!plan || preview || !forecastStart) return;
    const t = new Date(forecastStart).getTime() + hour * 3600_000;
    const elapsed = (t - new Date(plan.departure).getTime()) / 1000;
    plan.routes.forEach((r, i) => {
      const m = truckMarkers.current[i];
      if (!m) return;
      m.setLngLat(positionAt(r.track, elapsed));
      // Before departure / after arrival all trucks share one spot: show only the selected one.
      const onRoad = elapsed > 0 && elapsed < r.total_s;
      m.getElement().style.display = onRoad || r.id === selectedId ? "" : "none";
      m.getElement().classList.toggle("is-waiting", elapsed <= 0);
    });
  }

  // ---------- react → map ----------
  useEffect(syncRoutes, [props.plan, props.preview, props.origin, props.destination]);
  useEffect(syncSelection, [props.selectedId, props.hoveredId]);
  useEffect(syncHeat, [props.heat]);
  useEffect(syncHeatVisibility, [props.showHeat]);
  useEffect(syncTime, [props.hour, props.heatLayer, props.heat, props.bands, props.forecastStart]);
  useEffect(() => {
    const { focus, plan } = props;
    const map = mapRef.current;
    const cp = plan?.routes.find((r) => r.id === focus?.routeId)?.checkpoints[focus?.index ?? -1];
    if (!map || !cp || !focus) return;
    map.flyTo({ center: [cp.lon, cp.lat], zoom: Math.max(map.getZoom(), 7.5), duration: 700 });
    popup.current.setLngLat([cp.lon, cp.lat]).setHTML(checkpointHtml(focus.routeId, cp)).addTo(map);
  }, [props.focus]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={container} className="map" />;
}

function cumulative(coords: [number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < coords.length; i++) {
    const [x0, y0] = coords[i - 1];
    const [x1, y1] = coords[i];
    const kx = Math.cos((y1 * Math.PI) / 180);
    out.push(out[i - 1] + Math.hypot((x1 - x0) * kx, y1 - y0));
  }
  return out;
}

function sliceByFraction(coords: [number, number][], cum: number[], fraction: number): [number, number][] {
  if (fraction >= 1 || coords.length < 2) return coords;
  const target = cum[cum.length - 1] * fraction;
  let i = 1;
  while (i < cum.length && cum[i] < target) i++;
  if (i >= cum.length) return coords;
  const t = (target - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
  const [x0, y0] = coords[i - 1];
  const [x1, y1] = coords[i];
  return [...coords.slice(0, i), [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]];
}

function el(tag: string, className: string, text: string) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function checkpointHtml(routeId: string, cp: PlanResponse["routes"][number]["checkpoints"][number]) {
  const drivers = cp.drivers.length ? `<div class="pop-drivers">${cp.drivers.map(esc).join("<br>")}</div>` : "";
  const missing = cp.forecast_available ? "" : `<div class="pop-warn">Outside forecast range</div>`;
  return `<div class="pop">
    <div class="pop-head"><span class="pop-route" style="--route:${ROUTE_COLORS[routeId]}">${routeId}</span>
      Mile ${cp.mile.toLocaleString()} <span class="pill lvl-${cp.level}">${riskLabel(cp.level)}</span></div>
    <div class="pop-eta">ETA ${fmtTime(cp.eta)}</div>
    <div class="pop-grid">
      <span>Wind</span><b>${cp.wind_mph.toFixed(0)} mph</b><span>Gusts</span><b>${cp.gust_mph.toFixed(0)} mph</b>
      <span>Rain</span><b>${cp.rain_in_hr.toFixed(2)} in/hr</b><span>Snow</span><b>${cp.snow_in_hr.toFixed(2)} in/hr</b>
    </div>
    <div class="pop-sky">${weatherText(cp.weather_code)}</div>${drivers}${missing}
  </div>`;
}

function stopHtml(routeId: string, s: PlanResponse["routes"][number]["stops"][number]) {
  const what = s.kind === "rest" ? "10-hour off-duty rest" : "30-minute break";
  return `<div class="pop"><div class="pop-head"><span class="pop-route" style="--route:${ROUTE_COLORS[routeId]}">${routeId}</span> HOS stop · mile ${s.mile}</div>
    <div class="pop-eta">${what}</div><div class="pop-sky">Starts ${fmtTime(s.eta)}</div></div>`;
}

function heatHtml(data: HeatmapResponse, k: number, h: number, at: Date) {
  const i = k * data.hours + Math.min(h, data.hours - 1);
  const s = data.series;
  return `<div class="pop"><div class="pop-head">Corridor forecast <span class="pill lvl-${Math.floor(s.score[i])}">${riskLabel(s.score[i])}</span></div>
    <div class="pop-eta">${fmtTime(at)}</div>
    <div class="pop-grid"><span>Wind</span><b>${Math.round(s.wind[i])} mph</b><span>Rain</span><b>${s.rain[i].toFixed(2)} in/hr</b>
    <span>Snow</span><b>${s.snow[i].toFixed(2)} in/hr</b></div></div>`;
}
