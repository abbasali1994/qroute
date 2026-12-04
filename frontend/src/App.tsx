import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api/client";
import type { HeatLayer, HeatmapResponse, PlanEvent, PlanResponse, PlanStage, RiskRules, RoutePreview } from "./api/types";
import { CheckpointTable } from "./components/CheckpointTable";
import { DepartureWindow } from "./components/DepartureWindow";
import { Legend } from "./components/Legend";
import { Logo } from "./components/Logo";
import { Recommendation } from "./components/Recommendation";
import { RouteCards } from "./components/RouteCards";
import { RiskTimeline } from "./components/RiskTimeline";
import { RoutingLoader } from "./components/RoutingLoader";
import { TimeControls } from "./components/TimeControls";
import { TripForm, type TripFormState } from "./components/TripForm";
import { nextQuarterHour, toLocalInput } from "./lib/format";
import { MapView, type MapFocus } from "./map/MapView";

const initialForm = (): TripFormState => ({
  origin: null,
  destination: null,
  departureLocal: toLocalInput(nextQuarterHour()),
  loadLb: 40_000,
  intervalMi: 25,
  applyHos: true,
});

type HeatStatus = "idle" | "loading" | "ready" | "error";

const sameGeometry = (a: { geometry: [number, number][] }[], b: { geometry: [number, number][] }[]) =>
  a.length === b.length && a.every((r, i) => r.geometry.length === b[i].geometry.length && String(r.geometry[0]) === String(b[i].geometry[0]));

export default function App() {
  const [rules, setRules] = useState<RiskRules | null>(null);
  const [form, setForm] = useState<TripFormState>(initialForm);
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [heat, setHeat] = useState<HeatmapResponse | null>(null);
  const [heatStatus, setHeatStatus] = useState<HeatStatus>("idle");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hour, setHour] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [heatLayer, setHeatLayer] = useState<HeatLayer>("score");
  const [showHeat, setShowHeat] = useState(true);
  const [focus, setFocus] = useState<MapFocus | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [stage, setStage] = useState<{ name: PlanStage; points?: number }>({ name: "routing" });
  const [preview, setPreview] = useState<RoutePreview[] | null>(null);

  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const planAbort = useRef<AbortController | null>(null);
  const heatAbort = useRef<AbortController | null>(null);
  const heatKey = useRef("");
  const planRef = useRef(plan);
  planRef.current = plan;

  useEffect(() => {
    api.rules().then(setRules).catch(() => setRules(null));
  }, []);

  const loadHeat = useCallback(async (departure: string, loadLb: number, routes: { distance_mi: number; geometry: [number, number][] }[]) => {
    // The corridor forecast depends on geometry, departure and load — not the checkpoint interval.
    const key = JSON.stringify([departure, loadLb, routes.map((r) => [r.distance_mi, r.geometry.length])]);
    if (key === heatKey.current) return;
    heatKey.current = key;
    heatAbort.current?.abort();
    const ctrl = new AbortController();
    heatAbort.current = ctrl;
    setHeat(null);
    setHeatStatus("loading");
    try {
      const data = await api.heatmap({ departure, load_lb: loadLb, routes: routes.map((r) => r.geometry) }, ctrl.signal);
      setHeat(data);
      setHeatStatus("ready");
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      heatKey.current = "";
      setHeatStatus("error");
    }
  }, []);

  const runPlan = useCallback(
    async (f: TripFormState) => {
      if (!f.origin || !f.destination) return;
      const departure = new Date(f.departureLocal);
      if (Number.isNaN(departure.getTime())) return setError("Enter a valid departure time.");
      if (departure.getTime() < Date.now() - 3600_000) return setError("Departure can't be in the past.");
      planAbort.current?.abort();
      const ctrl = new AbortController();
      planAbort.current = ctrl;
      setPlanning(true);
      setError(null);
      setPlaying(false);
      setStage({ name: "routing" });
      const onEvent = (e: PlanEvent) => {
        if (ctrl.signal.aborted) return;
        if (e.type === "progress") setStage({ name: e.stage, points: e.points });
        if (e.type === "routes") {
          setStage({ name: "routes" });
          // New trip geometry: draw it now and start the corridor forecast in parallel with scoring.
          if (!planRef.current || !sameGeometry(planRef.current.routes, e.routes)) setPreview(e.routes);
          loadHeat(e.departure, f.loadLb, e.routes);
        }
      };
      try {
        const p = await api.planStream(
          {
            origin: f.origin,
            destination: f.destination,
            departure: departure.toISOString(),
            load_lb: f.loadLb,
            interval_mi: f.intervalMi,
            apply_hos: f.applyHos,
          },
          onEvent,
          ctrl.signal,
        );
        setPlan(p);
        setSelectedId(p.recommendation.route_id);
        setHour((new Date(p.departure).getTime() - new Date(p.forecast_start).getTime()) / 3600_000);
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setError(err instanceof ApiError ? err.message : "Something went wrong while planning.");
      } finally {
        if (planAbort.current === ctrl) {
          setPlanning(false);
          setPreview(null);
        }
      }
    },
    [loadHeat],
  );

  // Refs keep these callbacks stable, so memoised children don't re-render while the slider moves.
  const formRef = useRef(form);
  formRef.current = form;
  const hasPlan = useRef(false);
  hasPlan.current = plan !== null;

  const onFormChange = useCallback(
    (patch: Partial<TripFormState>, replan = false) => {
      const next = { ...formRef.current, ...patch };
      formRef.current = next;
      setForm(next);
      const pickedSample = "origin" in patch && "destination" in patch;
      if (replan && next.origin && next.destination && (hasPlan.current || pickedSample)) runPlan(next);
    },
    [runPlan],
  );
  const onSubmit = useCallback(() => runPlan(formRef.current), [runPlan]);
  const onUseDeparture = useCallback(
    (iso: string) => onFormChange({ departureLocal: toLocalInput(new Date(iso)) }, true),
    [onFormChange],
  );
  const onFocusCheckpoint = useCallback(
    (index: number) => setFocus((f) => ({ routeId: selectedRef.current ?? "", index, nonce: (f?.nonce ?? 0) + 1 })),
    [],
  );

  const selected = plan?.routes.find((r) => r.id === selectedId) ?? null;
  const forecastStart = plan?.forecast_start ?? null;
  const elapsed = plan && forecastStart
    ? (new Date(forecastStart).getTime() + hour * 3600_000 - new Date(plan.departure).getTime()) / 1000
    : null;
  const departureHour = plan && forecastStart ? (new Date(plan.departure).getTime() - new Date(forecastStart).getTime()) / 3600_000 : 0;
  const bands = useMemo(() => (rules ? { wind: rules.wind, rain: rules.rain, snow: rules.snow } : null), [rules]);
  const nowMinute = Math.floor(Date.now() / 60_000);
  const [minDeparture, maxDeparture] = useMemo(() => {
    const now = new Date(nowMinute * 60_000);
    return [toLocalInput(now), toLocalInput(new Date(now.getTime() + 7 * 86400_000))];
  }, [nowMinute]);

  return (
    <div className="app">
      <aside className="sidebar">
        <header className="brand">
          <Logo />
          <div>
            <h1>Q<span>Route</span></h1>
            <p>Weather-aware truck routing</p>
          </div>
        </header>

        <TripForm
          value={form}
          onChange={onFormChange}
          onSubmit={onSubmit}
          loading={planning}
          minDeparture={minDeparture}
          maxDeparture={maxDeparture}
        />

        {error && <div className="error" role="alert">{error}</div>}

        {plan && (
          <div className={`results${planning ? " stale" : ""}`}>
            <Recommendation plan={plan} />
            <DepartureWindow window={plan.departure_window} onUse={onUseDeparture} />
            <RouteCards plan={plan} selectedId={selectedId} onSelect={setSelectedId} onHover={setHoveredId} elapsed={elapsed} />
            {selected && <CheckpointTable route={selected} onFocus={onFocusCheckpoint} />}
            <p className="footnote">
              Routing: {plan.routing_source === "valhalla" ? "Valhalla truck profile" : "OSRM"} (OpenStreetMap) · Weather: Open-Meteo ·
              Times shown in your local timezone.
            </p>
          </div>
        )}

        {!plan && planning && (
          <div className="skeletons" aria-hidden>
            <div className="skeleton tall" />
            {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ animationDelay: `${i * 0.12}s` }} />)}
          </div>
        )}

        {!plan && !planning && (
          <div className="empty-state">
            <h3>How it works</h3>
            <ol>
              <li>We fetch three truck-legal routes for your load.</li>
              <li>Every 10 / 25 / 50 miles we compute when the truck will be there (incl. HOS breaks) and pull the forecast for that hour.</li>
              <li>Wind, rain and snow are scored against the risk table and load rules.</li>
              <li>The safest route wins: fewest Severe miles, then High miles, average risk, then time.</li>
            </ol>
          </div>
        )}
      </aside>

      <main className="map-area">
        <MapView
          plan={plan}
          preview={planning ? preview : null}
          selectedId={selectedId}
          hoveredId={hoveredId}
          onSelect={setSelectedId}
          onHover={setHoveredId}
          origin={form.origin}
          destination={form.destination}
          heat={heat}
          heatLayer={heatLayer}
          showHeat={showHeat}
          bands={bands}
          hour={hour}
          forecastStart={heat?.start ?? forecastStart}
          focus={focus}
        />
        {plan && <Legend rules={rules} layer={heatLayer} />}
        {plan && forecastStart && (
          <TimeControls
            start={forecastStart}
            hour={hour}
            onHour={setHour}
            playing={playing}
            onPlaying={setPlaying}
            layer={heatLayer}
            onLayer={setHeatLayer}
            showHeat={showHeat}
            onShowHeat={setShowHeat}
            heatStatus={heatStatus}
            heatInfo={heat ? `${heat.points.length} forecast points · ${heat.spacing_km} km grid` : undefined}
            departureHour={departureHour}
            arrivalHour={selected ? departureHour + selected.total_s / 3600 : null}
            timeline={
              <RiskTimeline
                routes={plan.routes}
                departure={plan.departure}
                forecastStart={forecastStart}
                maxHours={48}
                selectedId={selectedId}
                hoveredId={hoveredId}
                onSelect={setSelectedId}
                onHover={setHoveredId}
              />
            }
          />
        )}
        {planning && (
          <RoutingLoader
            origin={form.origin}
            destination={form.destination}
            stage={stage.name}
            points={stage.points}
            compact={plan !== null || preview !== null}
          />
        )}
      </main>
    </div>
  );
}
