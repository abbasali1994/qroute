import { memo } from "react";
import type { Place } from "../api/types";
import { PlaceInput } from "./PlaceInput";

export interface TripFormState {
  origin: Place | null;
  destination: Place | null;
  departureLocal: string;
  loadLb: number;
  intervalMi: 10 | 25 | 50;
  applyHos: boolean;
}

const SAMPLES: { label: string; origin: Place; destination: Place }[] = [
  { label: "Chicago → Denver", origin: { label: "Chicago, Illinois, US", lat: 41.8781, lon: -87.6298 }, destination: { label: "Denver, Colorado, US", lat: 39.7392, lon: -104.9903 } },
  { label: "Seattle → Salt Lake City", origin: { label: "Seattle, Washington, US", lat: 47.6062, lon: -122.3321 }, destination: { label: "Salt Lake City, Utah, US", lat: 40.7608, lon: -111.891 } },
  { label: "Dallas → Atlanta", origin: { label: "Dallas, Texas, US", lat: 32.7767, lon: -96.797 }, destination: { label: "Atlanta, Georgia, US", lat: 33.749, lon: -84.388 } },
];

interface Props {
  value: TripFormState;
  onChange: (patch: Partial<TripFormState>, replan?: boolean) => void;
  onSubmit: () => void;
  loading: boolean;
  minDeparture: string;
  maxDeparture: string;
}

export const TripForm = memo(function TripForm({ value, onChange, onSubmit, loading, minDeparture, maxDeparture }: Props) {
  const ready = value.origin && value.destination && value.departureLocal;
  return (
    <form
      className="trip-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSubmit();
      }}
    >
      <PlaceInput label="Origin" marker="origin" value={value.origin} onChange={(origin) => onChange({ origin })} placeholder="City, address or lat,lon" />
      <button
        type="button"
        className="swap"
        title="Swap origin and destination"
        aria-label="Swap origin and destination"
        onClick={() => onChange({ origin: value.destination, destination: value.origin })}
      >
        ⇅
      </button>
      <PlaceInput label="Destination" marker="destination" value={value.destination} onChange={(destination) => onChange({ destination })} placeholder="City, address or lat,lon" />

      <div className="row">
        <label className="field">
          <span className="field-label">Departure</span>
          <input
            type="datetime-local"
            value={value.departureLocal}
            min={minDeparture}
            max={maxDeparture}
            onChange={(e) => onChange({ departureLocal: e.target.value })}
            required
          />
        </label>
        <label className="field">
          <span className="field-label">Load weight</span>
          <div className="suffix-input">
            <input
              type="number"
              min={0}
              max={80000}
              step={500}
              value={value.loadLb}
              onChange={(e) => onChange({ loadLb: Number(e.target.value) })}
              onBlur={() => onChange({}, true)}
              required
            />
            <span>lb</span>
          </div>
        </label>
      </div>

      <div className="row align-end">
        <div className="field">
          <span className="field-label">Weather checkpoint every</span>
          <div className="segmented" role="radiogroup" aria-label="Checkpoint interval">
            {([10, 25, 50] as const).map((mi) => (
              <button
                key={mi}
                type="button"
                role="radio"
                aria-checked={value.intervalMi === mi}
                className={value.intervalMi === mi ? "on" : ""}
                onClick={() => onChange({ intervalMi: mi }, true)}
              >
                {mi} mi
              </button>
            ))}
          </div>
        </div>
        <label className="toggle" title="Add FMCSA hours-of-service stops: 30-min break after 8 h driving, 10-h rest after 11 h">
          <input type="checkbox" checked={value.applyHos} onChange={(e) => onChange({ applyHos: e.target.checked }, true)} />
          <span>HOS breaks</span>
        </label>
      </div>

      <button className="primary" type="submit" disabled={!ready || loading}>
        {loading ? <><span className="spinner" /> Planning routes…</> : "Find safest route"}
      </button>

      <div className="samples">
        <span>Try:</span>
        {SAMPLES.map((s) => (
          <button key={s.label} type="button" className="chip" onClick={() => onChange({ origin: s.origin, destination: s.destination }, true)}>
            {s.label}
          </button>
        ))}
      </div>
    </form>
  );
});
