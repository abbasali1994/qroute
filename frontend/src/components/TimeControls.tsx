import { type ReactNode, useEffect, useRef } from "react";
import type { HeatLayer } from "../api/types";
import { fmtClock, fmtDay, fmtTime } from "../lib/format";
import { HEAT_LAYERS } from "../lib/risk";

const MAX_HOURS = 48;
const PLAY_HOURS_PER_SECOND = 3;

interface Props {
  start: string;
  hour: number;
  onHour: (h: number) => void;
  playing: boolean;
  onPlaying: (p: boolean) => void;
  layer: HeatLayer;
  onLayer: (l: HeatLayer) => void;
  showHeat: boolean;
  onShowHeat: (v: boolean) => void;
  heatStatus: "idle" | "loading" | "ready" | "error";
  heatInfo?: string;
  departureHour: number;
  arrivalHour: number | null;
  /** Rows drawn on the same time axis as the slider (the per-route risk timeline). */
  timeline?: ReactNode;
}

export function TimeControls(p: Props) {
  const startMs = new Date(p.start).getTime();
  const at = new Date(startMs + p.hour * 3600_000);
  const hourRef = useRef(p.hour);
  hourRef.current = p.hour;

  useEffect(() => {
    if (!p.playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const next = hourRef.current + ((now - last) / 1000) * PLAY_HOURS_PER_SECOND;
      last = now;
      if (next >= MAX_HOURS) {
        p.onHour(MAX_HOURS);
        p.onPlaying(false);
        return;
      }
      p.onHour(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.playing]);

  const ticks = Array.from({ length: MAX_HOURS / 6 + 1 }, (_, i) => i * 6);
  const pct = (h: number) => `${(h / MAX_HOURS) * 100}%`;

  return (
    <div className="time-controls">
      <div className="tc-top">
        <button
          type="button"
          className="play"
          onClick={() => {
            if (!p.playing && p.hour >= MAX_HOURS) p.onHour(0);
            p.onPlaying(!p.playing);
          }}
          aria-label={p.playing ? "Pause" : "Play forecast"}
        >
          {p.playing ? "❚❚" : "▶"}
        </button>
        <div className="tc-time">
          <b>{fmtTime(at)}</b>
          <small>{relativeToDeparture(p.hour - p.departureHour)}</small>
        </div>
        <div className="segmented small" role="radiogroup" aria-label="Heatmap layer">
          {HEAT_LAYERS.map((l) => (
            <button key={l.key} type="button" role="radio" aria-checked={p.layer === l.key} className={p.layer === l.key ? "on" : ""} onClick={() => p.onLayer(l.key)}>
              {l.label}
            </button>
          ))}
        </div>
        <label className="toggle small">
          <input type="checkbox" checked={p.showHeat} onChange={(e) => p.onShowHeat(e.target.checked)} />
          <span>Heatmap</span>
        </label>
        <span className={`heat-status ${p.heatStatus}`}>
          {p.heatStatus === "loading" && <><span className="spinner small" /> Loading corridor forecast…</>}
          {p.heatStatus === "error" && "Heatmap unavailable"}
          {p.heatStatus === "ready" && p.heatInfo}
        </span>
      </div>
      {/* Two-column grid: route labels | time axis. Timeline, slider and ticks share the axis exactly. */}
      <div className="tc-axis">
        {p.timeline}
        <span className="tl-gutter" />
        <div className="slider-wrap" style={{ ["--pct" as string]: pct(p.hour) }}>
          <i className="tc-playhead" style={{ left: pct(p.hour) }} />
          <input
            type="range"
            min={0}
            max={MAX_HOURS}
            step={0.05}
            value={p.hour}
            onChange={(e) => {
              p.onPlaying(false);
              p.onHour(Number(e.target.value));
            }}
            aria-label="Forecast hour"
            aria-valuetext={fmtTime(at)}
          />
          <i className="tc-mark dep" style={{ left: pct(p.departureHour) }} title="Departure" />
          {p.arrivalHour != null && p.arrivalHour <= MAX_HOURS && <i className="tc-mark arr" style={{ left: pct(p.arrivalHour) }} title="Arrival (selected route)" />}
          <div className="ticks">
            {ticks.map((h, i) => {
              const d = new Date(startMs + h * 3600_000);
              const prev = new Date(startMs + (h - 6) * 3600_000);
              const newDay = i === 0 || d.getDate() !== prev.getDate();
              return (
                <span key={h} className={i % 2 ? "minor" : ""} style={{ left: pct(h) }}>
                  {newDay ? fmtDay(d) : fmtClock(d)}
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function relativeToDeparture(hours: number): string {
  const mins = Math.round(Math.abs(hours) * 60);
  if (mins === 0) return "At departure";
  const text = mins < 60 ? `${mins} m` : `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, "0")} m`;
  return hours < 0 ? `${text} before departure` : `Departure + ${text}`;
}
