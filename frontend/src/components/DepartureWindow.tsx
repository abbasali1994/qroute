import { memo, useState } from "react";
import type { DepartureOption, DepartureWindow as Window } from "../api/types";
import { fmtTime } from "../lib/format";
import { RISK_COLORS, riskLabel } from "../lib/risk";
import { ROUTE_COLORS } from "../map/routeColors";

interface Props {
  window: Window;
  onUse: (departureIso: string) => void;
}

/** How risky is the best route for each departure in the next N hours — and is it worth waiting? */
export const DepartureWindow = memo(function DepartureWindow({ window: w, onUse }: Props) {
  const [hovered, setHovered] = useState<DepartureOption | null>(null);
  const now = w.options[0];
  if (!now) return null;
  const s = w.suggestion;
  const shown = hovered ?? s ?? now;

  return (
    <section className="departure-window">
      <div className="section-head">
        <h3>Departure window <small>next {w.hours} h</small></h3>
      </div>

      {s ? (
        <div className="dw-suggestion">
          <div>
            <b>Leave {fmtTime(s.departure)}</b> <span className="dw-later">+{s.offset_h} h</span>
            <p>{improvement(now, s)} · Route {s.route_id} · arrive {fmtTime(s.arrival)}</p>
          </div>
          <button type="button" className="dw-use" onClick={() => onUse(s.departure)}>Use this time</button>
        </div>
      ) : (
        <p className="dw-ok">✓ {noSuggestionText(w.options)}</p>
      )}

      <div className="dw-strip" role="list" onMouseLeave={() => setHovered(null)}>
        {w.options.map((o) => (
          <button
            key={o.offset_h}
            type="button"
            role="listitem"
            className={`dw-cell${o.offset_h === 0 ? " now" : ""}${o === s ? " best" : ""}`}
            style={{ background: RISK_COLORS[o.max_level] }}
            onMouseEnter={() => setHovered(o)}
            onFocus={() => setHovered(o)}
            onClick={() => o.offset_h !== 0 && onUse(o.departure)}
            aria-label={`Leave ${fmtTime(o.departure)}: worst ${riskLabel(o.max_level)} on Route ${o.route_id}`}
          />
        ))}
      </div>
      <div className="dw-axis">
        <span>Planned</span>
        <span>+{Math.round(w.hours / 3)} h</span>
        <span>+{Math.round((2 * w.hours) / 3)} h</span>
        <span>+{w.hours} h</span>
      </div>
      <p className="dw-detail">
        <span className="pop-route" style={{ ["--route" as string]: ROUTE_COLORS[shown.route_id] }}>{shown.route_id}</span>
        {shown.offset_h === 0 ? "Planned" : `+${shown.offset_h} h`} · {fmtTime(shown.departure)} · worst{" "}
        <span className={`pill lvl-${shown.max_level}`}>{riskLabel(shown.max_level)}</span> ·{" "}
        {Math.round(shown.miles.severe)} Severe / {Math.round(shown.miles.high)} High mi
      </p>
    </section>
  );
});

/** Lowest-risk option (earliest on ties), by the same order the backend ranks with. */
function safest(options: DepartureOption[]): DepartureOption {
  const key = (o: DepartureOption) => [o.miles.no_travel, o.miles.severe, o.miles.high, Math.round(o.avg_risk * 100), o.offset_h];
  return options.reduce((best, o) => {
    const a = key(o), b = key(best);
    const i = a.findIndex((v, j) => v !== b[j]);
    return i >= 0 && a[i] < b[i] ? o : best;
  });
}

function noSuggestionText(options: DepartureOption[]): string {
  const now = options[0];
  if (now.max_level === 0) return "No elevated risk on the best route at your departure.";
  const best = safest(options);
  if (best.offset_h === 0) return "Your departure is already the safest time in this window.";
  return `Leaving +${best.offset_h} h trims average risk only slightly (${now.avg_risk.toFixed(2)} → ${best.avg_risk.toFixed(2)}): not worth waiting.`;
}

function improvement(now: DepartureOption, later: DepartureOption): string {
  const rows: [keyof DepartureOption["miles"], string][] = [["no_travel", "No-Travel"], ["severe", "Severe"], ["high", "High"]];
  for (const [key, label] of rows) {
    const diff = Math.round(now.miles[key] - later.miles[key]);
    if (diff > 0) return later.miles[key] === 0 ? `avoids all ${diff} ${label} miles` : `${diff} fewer ${label} miles`;
  }
  return `average risk ${now.avg_risk.toFixed(2)} → ${later.avg_risk.toFixed(2)}`;
}
