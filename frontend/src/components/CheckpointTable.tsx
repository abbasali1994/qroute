import { memo, useState } from "react";
import type { RoutePlan } from "../api/types";
import { fmtTime } from "../lib/format";
import { riskLabel, weatherText } from "../lib/risk";

interface Props {
  route: RoutePlan;
  onFocus: (index: number) => void;
}

export const CheckpointTable = memo(function CheckpointTable({ route, onFocus }: Props) {
  const [elevatedOnly, setElevatedOnly] = useState(false);
  const rows = elevatedOnly ? route.checkpoints.filter((c) => c.level > 0) : route.checkpoints;
  return (
    <section className="checkpoints">
      <div className="section-head">
        <h3>Route {route.id} checkpoints <small>({route.checkpoints.length})</small></h3>
        <label className="toggle small">
          <input type="checkbox" checked={elevatedOnly} onChange={(e) => setElevatedOnly(e.target.checked)} />
          <span>Elevated risk only</span>
        </label>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Mile</th><th>ETA</th><th>Risk</th><th title="Sustained (gust)">Wind mph</th><th>Rain in/hr</th><th>Snow in/hr</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.index} onClick={() => onFocus(c.index)} title={c.drivers.join("\n") || weatherText(c.weather_code)}>
                <td>{c.mile.toLocaleString()}</td>
                <td>{fmtTime(c.eta)}</td>
                <td><span className={`pill lvl-${c.level}`}>{riskLabel(c.level)}</span>{!c.forecast_available && <span className="na" title="Outside forecast range">?</span>}</td>
                <td>{c.wind_mph.toFixed(0)} <small>({c.gust_mph.toFixed(0)})</small></td>
                <td>{c.rain_in_hr.toFixed(2)}</td>
                <td>{c.snow_in_hr.toFixed(2)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={6} className="empty">No elevated-risk checkpoints on this route.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
});
