import { memo } from "react";
import type { PlanResponse } from "../api/types";
import { ROUTE_COLORS } from "../map/routeColors";

export const Recommendation = memo(function Recommendation({ plan }: { plan: PlanResponse }) {
  const rec = plan.recommendation;
  const route = plan.routes.find((r) => r.id === rec.route_id)!;
  const danger = route.stats.miles_by_level.no_travel > 0;
  return (
    <section className={`recommendation${danger ? " danger" : ""}`} aria-live="polite">
      <div className="rec-title">
        <span className="route-id" style={{ ["--route" as string]: ROUTE_COLORS[route.id] }}>{route.id}</span>
        <div>
          <small>{danger ? "Least-bad option" : "Recommended"}</small>
          <h2>Route {route.id} <span>{route.name}</span></h2>
        </div>
      </div>
      {rec.warning && <p className="rec-warning">⚠ {rec.warning}</p>}
      <ul className="rec-reasons">
        {rec.reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
      <details className="rec-criteria">
        <summary>How routes are ranked</summary>
        <ol>{rec.criteria.map((c) => <li key={c}>{c}</li>)}</ol>
        <p>Each checkpoint represents the road halfway to its neighbours, so risk miles always add up to the route length. Weather is sampled at the truck's ETA at each checkpoint.</p>
      </details>
    </section>
  );
});
