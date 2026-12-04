/** Where is the truck `elapsed` seconds after departure? Linear between [lon, lat, t] keyframes. */
export function positionAt(track: [number, number, number][], elapsed: number): [number, number] {
  if (track.length === 0) return [0, 0];
  if (elapsed <= track[0][2]) return [track[0][0], track[0][1]];
  const last = track[track.length - 1];
  if (elapsed >= last[2]) return [last[0], last[1]];
  let lo = 0;
  let hi = track.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (track[mid][2] <= elapsed) lo = mid;
    else hi = mid;
  }
  const a = track[lo];
  const b = track[hi];
  const t = b[2] === a[2] ? 0 : (elapsed - a[2]) / (b[2] - a[2]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** 0–1 progress along the route at `elapsed` (by distance would need geometry; time is fine for UI). */
export function statusAt(track: [number, number, number][], elapsed: number): "not-departed" | "en-route" | "arrived" {
  if (elapsed < 0) return "not-departed";
  if (elapsed >= track[track.length - 1][2]) return "arrived";
  return "en-route";
}
