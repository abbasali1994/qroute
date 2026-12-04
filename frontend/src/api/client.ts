import { decodeHeatmap } from "../lib/heatCodec";
import type { HeatmapResponse, Place, PlanEvent, PlanRequest, PlanResponse, RiskRules } from "./types";

const BASE = import.meta.env.VITE_API_BASE ?? "";

export class ApiError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError("Can't reach the server. Check your connection and try again.");
  }
  if (!res.ok) throw new ApiError(await errorMessage(res));
  return res.json() as Promise<T>;
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body.detail === "string") return body.detail;
    // DRF validation errors: { field: ["msg"] } or { non_field_errors: ["msg"] }
    const first = Object.entries(body)[0];
    if (first) {
      const [field, msgs] = first;
      const msg = Array.isArray(msgs) ? msgs[0] : JSON.stringify(msgs);
      return field === "non_field_errors" ? String(msg) : `${field.replace(/_/g, " ")}: ${msg}`;
    }
  } catch {
    /* fall through */
  }
  return `Request failed (HTTP ${res.status})`;
}

/**
 * POST /api/plan?stream=1 — newline-delimited JSON progress events. Calls `onEvent` for each one as
 * it arrives and resolves with the final plan (or throws the server's error event as an ApiError).
 */
async function planStream(body: PlanRequest, onEvent: (e: PlanEvent) => void, signal?: AbortSignal): Promise<PlanResponse> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/plan?stream=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError("Can't reach the server. Check your connection and try again.");
  }
  if (!res.ok || !res.body) throw new ApiError(await errorMessage(res));

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += value;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const event = JSON.parse(line) as PlanEvent;
      if (event.type === "error") throw new ApiError(event.detail);
      onEvent(event);
      if (event.type === "result") return event.plan;
    }
    if (done) throw new ApiError("The planner stopped before finishing. Please try again.");
  }
}

async function heatmap(
  body: { departure: string; load_lb: number; routes: [number, number][][] },
  signal?: AbortSignal,
): Promise<HeatmapResponse> {
  const res = await fetch(`${BASE}/api/heatmap?encoding=bin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new ApiError(await errorMessage(res));
  return decodeHeatmap(await res.arrayBuffer());
}

export const api = {
  rules: () => request<RiskRules>("/api/rules"),
  geocode: (q: string, signal?: AbortSignal) =>
    request<{ results: Place[] }>(`/api/geocode?q=${encodeURIComponent(q)}`, { signal }).then((r) => r.results),
  planStream,
  heatmap,
};
