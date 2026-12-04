import type { RoutePlan } from "../api/types";
import { riskColor, riskLabel } from "../lib/risk";

/** The route as a horizontal bar: each checkpoint's stretch of road, coloured by its risk level. */
export function RiskStrip({ route, elapsed }: { route: RoutePlan; elapsed: number | null }) {
  const total = route.distance_mi || 1;
  const marker = elapsed == null ? null : mileAt(route, elapsed) / total;
  return (
    <div className="risk-strip" role="img" aria-label={`Risk along Route ${route.id}`}>
      {route.checkpoints.map((c) => (
        <span
          key={c.index}
          style={{ flexGrow: c.coverage_mi / total, background: riskColor(c.level) }}
          title={`Mile ${c.mile}: ${riskLabel(c.level)}`}
        />
      ))}
      {marker != null && marker > 0 && marker < 1 && <i className="strip-marker" style={{ left: `${marker * 100}%` }} />}
    </div>
  );
}

function mileAt(route: RoutePlan, elapsed: number): number {
  const cps = route.checkpoints;
  if (elapsed <= 0) return 0;
  for (let i = 1; i < cps.length; i++) {
    if (cps[i].elapsed_s >= elapsed) {
      const a = cps[i - 1];
      const b = cps[i];
      const t = (elapsed - a.elapsed_s) / Math.max(1, b.elapsed_s - a.elapsed_s);
      return a.mile + (b.mile - a.mile) * t;
    }
  }
  return route.distance_mi;
}
