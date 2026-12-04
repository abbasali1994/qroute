import { useEffect, useState } from "react";
import type { Place, PlanStage } from "../api/types";
import { RISK_COLORS } from "../lib/risk";

/**
 * Shown while /api/plan streams. Steps follow the server's real progress events; within a step the
 * bar creeps forward slowly so long stages still feel alive.
 */
const STAGES: PlanStage[] = ["routing", "routes", "weather", "scoring"];
const stepLabel = (stage: PlanStage, points?: number) =>
  ({
    routing: "Finding truck-legal routes",
    routes: "Timing every checkpoint (incl. HOS stops)",
    weather: points ? `Pulling ${points.toLocaleString()} forecasts at each ETA` : "Pulling forecasts at each ETA",
    scoring: "Scoring risk & testing later departures",
  })[stage];

// One road, reused for the dashed lane, the truck's motion path and checkpoint placement.
const ROAD = "M 24 120 C 80 40, 140 40, 190 95 S 300 160, 360 85 S 440 30, 486 70";
const CHECKPOINTS: { x: number; y: number; level: number }[] = [
  { x: 62, y: 76, level: 0 },
  { x: 128, y: 55, level: 0 },
  { x: 190, y: 95, level: 1 },
  { x: 255, y: 135, level: 2 },
  { x: 330, y: 110, level: 0 },
  { x: 400, y: 55, level: 3 },
  { x: 458, y: 50, level: 0 },
];
const shortName = (p: Place | null) => p?.label.split(",")[0] ?? "";

interface Props {
  origin: Place | null;
  destination: Place | null;
  stage: PlanStage;
  points?: number;
  compact: boolean; // routes already on the map (or re-planning): small, non-blocking pill
}

export function RoutingLoader({ origin, destination, stage, points, compact }: Props) {
  const active = STAGES.indexOf(stage);
  const [creep, setCreep] = useState(0);
  useEffect(() => {
    setCreep(0);
    const start = performance.now();
    const id = window.setInterval(() => setCreep(1 - Math.exp(-(performance.now() - start) / 2500)), 100);
    return () => window.clearInterval(id);
  }, [stage]);
  const progress = Math.min(97, ((active + 0.15 + 0.8 * creep) / STAGES.length) * 100);

  if (compact) {
    return (
      <div className="replan-pill" role="status">
        <MiniTruck /> {active <= 1 ? "Planning routes…" : "Scoring weather…"} <span className="replan-step">{stepLabel(stage, points)}</span>
        <span className="pill-progress"><span style={{ width: `${progress}%` }} /></span>
      </div>
    );
  }

  return (
    <div className="routing-loader" role="status" aria-live="polite">
      <div className="rl-card">
        <div className="rl-trip">
          <span className="rl-place"><i className="dot origin" />{shortName(origin)}</span>
          <span className="rl-arrow">→</span>
          <span className="rl-place"><i className="dot destination" />{shortName(destination)}</span>
        </div>

        <svg className="rl-scene" viewBox="0 0 520 170" aria-hidden>
          <defs>
            <linearGradient id="rl-sky" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#e6f4f7" />
              <stop offset="1" stopColor="#f8fafc" />
            </linearGradient>
          </defs>
          <rect width="520" height="170" rx="14" fill="url(#rl-sky)" />
          {/* radar sweep */}
          <g className="rl-radar" transform="translate(440 120)">
            <circle r="34" className="rl-ring" />
            <circle r="20" className="rl-ring" />
            <path d="M0 0 L34 0 A34 34 0 0 0 24 -24 Z" className="rl-sweep" />
          </g>
          {/* weather drifting by */}
          <g className="rl-cloud c1"><Cloud /></g>
          <g className="rl-cloud c2"><Cloud /></g>
          <g className="rl-wind"><path d="M0 0 h38 a6 6 0 1 0 -6 -6" /><path d="M8 12 h46 a6 6 0 1 1 -6 6" /></g>
          <g className="rl-snow">
            {[0, 1, 2, 3, 4].map((i) => <circle key={i} cx={i * 14} cy={(i % 2) * 8} r="2.2" style={{ animationDelay: `${i * 0.35}s` }} />)}
          </g>
          {/* road */}
          <path d={ROAD} className="rl-road" />
          <path d={ROAD} className="rl-lane" />
          {/* checkpoints light up in risk colours as the truck sweeps the route */}
          {CHECKPOINTS.map((c, i) => (
            <g key={i} className="rl-cp" style={{ animationDelay: `${0.25 + i * 0.32}s` }}>
              <circle cx={c.x} cy={c.y} r="9" fill={RISK_COLORS[c.level]} opacity="0.25" className="rl-cp-pulse" style={{ animationDelay: `${0.25 + i * 0.32}s` }} />
              <circle cx={c.x} cy={c.y} r="5" fill={RISK_COLORS[c.level]} stroke="#fff" strokeWidth="2" />
            </g>
          ))}
          {/* the truck */}
          <g>
            <TruckShape />
            <animateMotion dur="2.6s" repeatCount="indefinite" rotate="auto" path={ROAD} keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines="0.45 0 0.55 1" />
          </g>
        </svg>

        <ol className="rl-steps">
          {STAGES.map((s, i) => (
            <li key={s} className={i < active ? "done" : i === active ? "active" : ""}>
              <span className="rl-step-icon">{i < active ? "✓" : i === active ? <span className="spinner small" /> : ""}</span>
              {stepLabel(s, i === active ? points : undefined)}
            </li>
          ))}
        </ol>
        <div className="rl-progress"><span style={{ width: `${progress}%` }} /></div>
      </div>
    </div>
  );
}

function TruckShape() {
  // drawn facing +x, centred on the road so rotate="auto" follows the curve
  return (
    <g transform="translate(-22 -15)">
      <rect x="0" y="4" width="30" height="18" rx="3" fill="#0b3d4c" />
      <rect x="3" y="8" width="24" height="3" rx="1.5" fill="#12667d" />
      <path d="M31 9 h8 l6 7 v6 h-14 z" fill="#12667d" />
      <path d="M33 11 h5 l4 5 h-9 z" fill="#bfe7f0" />
      <circle cx="8" cy="23" r="3.6" fill="#0f172a" stroke="#fff" strokeWidth="1.4" />
      <circle cx="22" cy="23" r="3.6" fill="#0f172a" stroke="#fff" strokeWidth="1.4" />
      <circle cx="38" cy="23" r="3.6" fill="#0f172a" stroke="#fff" strokeWidth="1.4" />
    </g>
  );
}

function Cloud() {
  return <path d="M10 22 a9 9 0 0 1 2-17.6 a12 12 0 0 1 22.6 3.4 a7 7 0 0 1 1.4 13.9 z" />;
}

function MiniTruck() {
  return (
    <svg className="mini-truck" viewBox="-23 -13 48 28" aria-hidden>
      <TruckShape />
    </svg>
  );
}
