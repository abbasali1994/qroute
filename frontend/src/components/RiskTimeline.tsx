import { memo } from "react";
import type { RoutePlan } from "../api/types";
import { RISK_COLORS, riskLabel } from "../lib/risk";
import { ROUTE_COLORS } from "../map/routeColors";

interface Span {
  from: number; // hours since forecast start
  to: number;
  level: number | "stop";
}

interface Props {
  routes: RoutePlan[];
  departure: string;
  forecastStart: string;
  maxHours: number;
  selectedId: string | null;
  hoveredId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}

/**
 * One row per route on the slider's time axis: the risk the truck meets at each moment of the trip,
 * with HOS stops shown as parked time. Read with the slider, it answers "when does it get bad?".
 */
export const RiskTimeline = memo(function RiskTimeline(p: Props) {
  const depHour = (new Date(p.departure).getTime() - new Date(p.forecastStart).getTime()) / 3600_000;
  const pct = (h: number) => `${(Math.max(0, Math.min(p.maxHours, h)) / p.maxHours) * 100}%`;
  const ordered = [...p.routes].sort((a, b) => a.id.localeCompare(b.id));
  return (
    <div className="timeline" onMouseLeave={() => p.onHover(null)}>
      {ordered.map((r) => {
        const spans = routeSpans(r, depHour);
        const end = depHour + r.total_s / 3600;
        return (
          <div
            key={r.id}
            className={`tl-row${r.id === p.selectedId ? " selected" : ""}${p.hoveredId && p.hoveredId !== r.id ? " dim" : ""}`}
            onClick={() => p.onSelect(r.id)}
            onMouseEnter={() => p.onHover(r.id)}
            title={`Route ${r.id}: risk along the trip by time`}
          >
            <span className="tl-label" style={{ ["--route" as string]: ROUTE_COLORS[r.id] }}>{r.id}</span>
            <div className="tl-track">
              {spans.map((s, i) =>
                s.from >= p.maxHours ? null : (
                  <i
                    key={i}
                    className={s.level === "stop" ? "tl-stop" : undefined}
                    style={{
                      left: pct(s.from),
                      width: `calc(${pct(s.to)} - ${pct(s.from)})`,
                      background: s.level === "stop" ? undefined : RISK_COLORS[s.level],
                    }}
                    title={s.level === "stop" ? "HOS stop (parked)" : riskLabel(s.level)}
                  />
                ),
              )}
              {end <= p.maxHours && <b className="tl-arrive" style={{ left: pct(end) }} title="Arrival" />}
            </div>
          </div>
        );
      })}
    </div>
  );
});

/** Checkpoint i covers the time halfway to its neighbours; same-level neighbours are merged. */
export function routeSpans(r: RoutePlan, depHour: number): Span[] {
  const cps = r.checkpoints;
  const hours = (s: number) => depHour + s / 3600;
  const spans: Span[] = [];
  cps.forEach((c, i) => {
    const from = i === 0 ? c.elapsed_s : (cps[i - 1].elapsed_s + c.elapsed_s) / 2;
    const to = i === cps.length - 1 ? c.elapsed_s : (c.elapsed_s + cps[i + 1].elapsed_s) / 2;
    const last = spans[spans.length - 1];
    if (last && last.level === c.level) last.to = hours(to);
    else spans.push({ from: hours(from), to: hours(to), level: c.level });
  });
  const dep = new Date(r.arrival).getTime() - r.total_s * 1000;
  for (const s of r.stops) {
    const start = (new Date(s.eta).getTime() - dep) / 1000;
    spans.push({ from: hours(start), to: hours(start + s.duration_s), level: "stop" });
  }
  return spans;
}
