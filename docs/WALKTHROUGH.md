# Loom walkthrough script (≈ 7–8 min)

Mapped to the evaluation weights: 40% logic · 40% UI/map/heatmap · 15% code · 5% docs.

**0:00 – Intro (30 s)**
"QRoute picks the safest of three truck routes by checking the weather the truck will actually
meet: forecast at each checkpoint's ETA, scored with the risk table and load rules."

**0:30 – Plan a trip (1 min)**
- Click the *Seattle → Salt Lake City* sample (mountain passes), set the load to 42,000 lb.
- While it plans, point at the live progress pill: the candidate routes draw in and the heatmap
  loads before scoring has finished (the API streams its stages).
- Show the three routes, the recommendation banner and its reasons ("Route C: same Severe/High
  miles as A, but lower average risk").

**1:30 – Logic (2.5 min)** ← 40%
- Hover a checkpoint: ETA, wind and gust, rain, snow, level, and *why* (drivers line).
- Point out that ETAs include the 65 mph cap and HOS (30-min break, 10-h rest; HOS markers on the map).
- Switch 25 → 10 mi: more checkpoints, re-plan in under a second (per-point forecast cache).
- Change the load from 42,000 to 25,000 lb: explain the load rules (35–44 mph > 40k → Severe;
  45–54 mph > 30k → No Travel).
- Open "How routes are ranked": No-Travel → Severe → High → avg risk → time; the midpoint rule
  for miles at risk (they always add up to the route length).
- Precipitation uses the hour bucket containing the ETA; wind is interpolated; rain includes showers.
- Departure window: the strip re-scores every departure over the next 36 h. Show a suggestion,
  then "Use this time" to re-plan. A wait is only suggested when it removes risky miles or lowers
  average risk by at least 0.1.

**4:00 – Map and heatmap (2 min)** ← 40%
- Press play: the heatmap animates smoothly (minute-level interpolation) and the trucks move,
  waiting at HOS stops.
- Switch Risk / Wind / Rain / Snow; hover the corridor for values at that hour.
- The risk timeline under the slider shows one lane per route, with hatched HOS stops. Hover a lane
  or card to highlight that route on the map.
- Explain the raster approach (density heatmaps show point density, not weather; Mercator-correct
  rows; ~1 ms per frame).
- Click the checkpoint table rows to fly to a checkpoint; show the mobile layout briefly.

**6:00 – Code (1.5 min)** ← 15%
- `backend/routing/domain/` pure, tested logic (risk.py, timeline.py, evaluation.py).
- `providers/` adapters with retry and caching; the 3-route guarantee via detours.
- `frontend/src/lib/heatGrid.ts`; `MapView.tsx` imperative MapLibre, no React re-render on scrub.
- Run `pytest` (98) and `npm test` (15).

**7:30 – Wrap (30 s)**
Single Docker service; README covers assumptions and limits (public endpoint limits, gross-weight
assumption, sustained wind).
