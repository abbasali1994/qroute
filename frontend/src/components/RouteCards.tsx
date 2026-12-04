import type { PlanResponse, RiskKey } from "../api/types";
import { fmtDuration, fmtMiles, fmtTime } from "../lib/format";
import { RISK_COLORS } from "../lib/risk";
import { ROUTE_COLORS } from "../map/routeColors";
import { RiskStrip } from "./RiskStrip";

const SHOWN: { key: RiskKey; label: string; level: number }[] = [
  { key: "no_travel", label: "No Travel", level: 4 },
  { key: "severe", label: "Severe", level: 3 },
  { key: "high", label: "High", level: 2 },
  { key: "moderate", label: "Moderate", level: 1 },
];

interface Props {
  plan: PlanResponse;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  elapsed: number | null;
}

export function RouteCards({ plan, selectedId, onSelect, onHover, elapsed }: Props) {
  const routes = [...plan.routes].sort((a, b) => a.rank - b.rank);
  return (
    <div className="route-cards">
      {routes.map((r) => {
        const m = r.stats.miles_by_level;
        const rests = r.stops.filter((s) => s.kind === "rest").length;
        const breaks = r.stops.length - rests;
        return (
          <button
            key={r.id}
            type="button"
            className={`route-card${r.id === selectedId ? " selected" : ""}${r.recommended ? " recommended" : ""}`}
            style={{ ["--route" as string]: ROUTE_COLORS[r.id] }}
            onClick={() => onSelect(r.id)}
            onMouseEnter={() => onHover(r.id)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(r.id)}
            onBlur={() => onHover(null)}
            aria-pressed={r.id === selectedId}
          >
            <div className="rc-head">
              <span className="route-id">{r.id}</span>
              <span className="rc-name">{r.name}</span>
              {r.recommended ? <span className="badge-rec">★ Safest</span> : <span className="rank">#{r.rank}</span>}
            </div>
            <div className="rc-metrics">
              <div><b>{fmtMiles(r.distance_mi)}</b><small>distance</small></div>
              <div><b>{fmtDuration(r.total_s)}</b><small>{r.stops.length ? `incl. ${fmtDuration(r.total_s - r.drive_s)} stops` : "travel time"}</small></div>
              <div><b>{fmtTime(r.arrival)}</b><small>arrival</small></div>
            </div>
            <RiskStrip route={r} elapsed={elapsed} />
            <div className="rc-risk">
              {SHOWN.map(({ key, label, level }) => (
                <span key={key} className={m[key] > 0 ? "has" : "none"}>
                  <i style={{ background: RISK_COLORS[level] }} />
                  {Math.round(m[key])} mi {label}
                </span>
              ))}
              <span className="avg" title="Mile-weighted mean of level 0 (Low) – 4 (No Travel)">avg risk {r.stats.avg_risk.toFixed(2)}</span>
            </div>
            {r.stops.length > 0 && (
              <div className="rc-stops">
                HOS: {breaks > 0 && `${breaks} × 30-min break`}{breaks > 0 && rests > 0 && ", "}{rests > 0 && `${rests} × 10-h rest`}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}
