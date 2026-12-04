import { memo } from "react";
import type { HeatLayer, RiskRules } from "../api/types";
import { RISK_COLORS, RISK_LABELS } from "../lib/risk";

export const Legend = memo(function Legend({ rules, layer }: { rules: RiskRules | null; layer: HeatLayer }) {
  const bands = layer === "score" || !rules ? null : rules[layer];
  const ranges = bands
    ? [
        `< ${bands.moderate}`,
        `${bands.moderate}–${bands.high}`,
        `${bands.high}–${bands.severe}`,
        `${bands.severe}–${bands.no_travel}`,
        `${bands.no_travel_inclusive ? "≥" : ">"} ${bands.no_travel}`,
      ]
    : null;
  return (
    <div className="legend">
      <div className="legend-title">{bands ? `${layer[0].toUpperCase()}${layer.slice(1)} (${bands.unit})` : "Weather risk"}</div>
      {RISK_LABELS.map((label, i) => (
        <div key={label} className="legend-row">
          <i style={{ background: RISK_COLORS[i] }} />
          <span>{label}</span>
          {ranges && <small>{ranges[i]}</small>}
        </div>
      ))}
      {!bands && <div className="legend-note">Load rules raise wind risk for heavy loads</div>}
    </div>
  );
});
