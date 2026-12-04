# QRoute: Weather-Aware Truck Routing

A React + Django app that helps a truck driver pick the **safest** of three routes. It checks the
weather the truck will actually meet: the forecast at each checkpoint is taken for the hour the
truck is due there, rather than "now". Each checkpoint is scored with the risk table and the
load-weight rules, and the result is shown on a map. The map also has a corridor heatmap with a
0–48 h forecast slider.

**Live app:** [qroute-production.up.railway.app](https://qroute-production.up.railway.app) · **Walkthrough:** _add Loom URL_

![stack](https://img.shields.io/badge/React_19-TypeScript-2563eb) ![stack](https://img.shields.io/badge/Django_5.2+-DRF-0b3d4c) ![tests](https://img.shields.io/badge/tests-113_passing-22a06b)

---

## What it does

1. **Input**: origin and destination (type-ahead geocoding, or `lat,lon`), departure date and time,
   load weight (lb). Options: checkpoint interval **10 / 25 / 50 mi**, and FMCSA hours-of-service stops.
2. **3 route options** from a truck routing engine (Valhalla `truck` costing, with the truck's
   gross weight).
3. **Checkpoints** every N miles. Each one gets an **ETA** that includes the truck speed cap and HOS
   breaks, and the forecast is read **for that ETA**.
4. **Risk** per checkpoint from the wind / rain / snow table and the load rules. Each checkpoint's
   level is its worst condition, and the popup says which condition caused it.
5. **Recommendation** in the specified order (fewest Severe miles → fewest High miles → lowest
   average risk → shortest time), with a plain-English reason against each alternative.
6. **Map**: all three routes coloured by risk, checkpoints with hover details (ETA, wind/gust,
   rain, snow, sky), HOS stops, route badges, and route summary cards with a risk strip.
7. **Corridor heatmap** with a **0–48 h slider** and play button. You can switch it between
   *Risk / Wind / Rain / Snow*. Each route's truck moves along its route to where it would be at
   the chosen hour.
8. **Risk timeline** under the slider: one lane per route, showing the risk over time, hatched
   HOS stops and the arrival. Hovering a route card, badge or lane highlights that route everywhere.
9. **Departure window**: the same routes are re-scored for every departure in the next 36 h, using
   one longer forecast fetch. If leaving later is meaningfully safer (fewer No-Travel/Severe/High
   miles, or average risk lower by ≥ 0.1), the app suggests that time and offers a one-click re-plan.
10. **Live progress**: planning streams its stages (routing → routes → weather → scoring). The
   candidate routes draw in on the map and the heatmap starts loading before scoring finishes.

## Architecture

```
frontend/  React 19 + TypeScript + Vite + MapLibre GL
  src/api/          typed client + response types
  src/lib/          risk palette, heat raster builder, truck position, formatting (unit-tested)
  src/map/          MapView: imperative MapLibre wrapper (sources/layers/popups)
  src/components/   form, place autocomplete, recommendation, route cards, checkpoint table, slider

backend/   Django + DRF (stateless, no database)
  routing/domain/      pure logic, no I/O
    risk.py            thresholds, load rules, continuous score
    timeline.py        drive time, truck speed cap, HOS stops, ETA ↔ position
    evaluation.py      checkpoint sampling, mile coverage, stats, recommendation
    geo.py             polyline decode, interpolation, simplification
  routing/providers/   I/O adapters (Valhalla/OSRM, Open-Meteo, Photon) with retries + caching
  routing/services/    planner.py (orchestration), heatmap.py (corridor lattice)
  routing/tests/       98 tests: rule boundaries, load rules, HOS, ranking, API contract
```

All the decision logic is in `routing/domain/`. It is pure Python and is tested exhaustively at
every threshold edge. Providers can be swapped by environment variable. The UI fetches the
thresholds it displays from `/api/rules`, so the legend can't drift from the backend.

### API

| Method | Path           | Purpose |
|--------|----------------|---------|
| GET    | `/api/geocode?q=` | Place suggestions |
| POST   | `/api/plan`    | `{origin, destination, departure, load_lb, interval_mi, apply_hos}` → 3 ranked routes with checkpoints, stops, risk segments, truck track, recommendation, departure window |
| POST   | `/api/plan?stream=1` | Same request as `/api/plan`, answered as NDJSON progress events: `progress` → `routes` (geometries) → `weather` (point count) → `scoring` → `result` \| `error` |
| POST   | `/api/heatmap` | `{departure, load_lb, routes}` → corridor lattice × 49 hourly frames (risk, wind, rain, snow) |
| POST   | `/api/heatmap?encoding=bin` | Same data in binary: `QRH1` · header length · JSON header · float32 points · uint8 layers (about 20 KB instead of about 160 KB as JSON) |
| GET    | `/api/rules`   | Risk thresholds and load rules (single source of truth) |
| GET    | `/api/health`  | Health check |

The heatmap is a separate call. The UI starts it as soon as the streamed `routes` event arrives,
so it loads while the weather for the checkpoints is still being scored. It is stateless: the
client sends back the route geometries, so no server session is needed. The binary encoding
quantises each layer to a byte. The risk score is quantised so that a value can never cross into
a different risk level.

## The logic, precisely

### Risk table: boundary interpretation
Adjacent bands in the table share their endpoints (e.g. Rain "0.10–0.25" and "0.25–0.50"). A shared
endpoint goes to the **higher** band, which is the conservative choice. The exception is the
No-Travel bound for rain and snow, which the table writes as strictly ">":

| | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind (mph) | < 25 | [25, 35) | [35, 45) | [45, 55) | ≥ 55 |
| Rain (in/hr) | < 0.10 | [0.10, 0.25) | [0.25, 0.50) | [0.50, 1.00] | > 1.00 |
| Snow (in/hr) | < 0.5 | [0.5, 1.0) | [1.0, 2.0) | [2.0, 3.0] | > 3.0 |

**Load rules** apply to wind only: ≥ 55 mph → No Travel; 45–54 mph with load **> 30,000 lb** →
No Travel; 35–44 mph with load **> 40,000 lb** → Severe. Both weight limits are strict, so exactly
30,000 lb doesn't escalate. A checkpoint's level is `max(wind after load rules, rain, snow)`.

### Weather at the truck's ETA
Forecasts come from Open-Meteo, hourly, in mph and inches, so no units are converted anywhere.
- **Wind** (sustained 10 m) is an instantaneous value, so it is **linearly interpolated** between
  the two hours around the ETA. Gusts are shown for context but aren't used to classify.
- **Rain and snow** are reported as the amount that fell in the *preceding* hour, i.e. an in/hr
  rate for (H−1, H]. A truck at 14:20 therefore gets the hour ending 15:00. Rain is `rain + showers`,
  because Open-Meteo's `rain` field leaves out convective showers.

### ETA model
- Truck routing engine time per segment, **capped at 65 mph**.
- **HOS** (on by default): a 30-min break after 8 h of driving, and a 10-h rest after 11 h of
  driving (the rest resets both clocks). The driver starts with fresh clocks. The 14-h window never
  binds under these assumptions (no loading time), so it isn't simulated.
- The ETA at a checkpoint is departure + driving time to it + every stop taken before it. Weather
  for later checkpoints on a long haul is therefore read hours, or days, later than for earlier ones.

### Checkpoints and "miles at risk"
Checkpoints sit at 0, N, 2N, … miles, plus the destination. Each one **represents the road halfway
to its neighbours** (the midpoint rule), so the miles per level always add up to the route length,
whatever the interval. Average risk is the mile-weighted mean of the level, 0 (Low) to 4 (No Travel).

### Recommendation
Routes are sorted lexicographically, exactly as specified, with one safety step added at the front:

0. fewest **No-Travel** miles (a route through No-Travel conditions is never preferred over one without)
1. fewest **Severe** miles
2. fewest **High** miles
3. lowest **average risk**
4. shortest **travel time** (including HOS stops)

Miles are compared at 0.1 mi and average risk at 0.01, so floating-point noise can't override
travel time. If every route crosses No-Travel weather, the app still shows the least-bad route, but
with a warning to delay departure or lighten the load.

### Three routes, always
Valhalla returns up to two alternates. When an engine returns fewer than three distinct routes, the
planner asks for detours through via-points offset to either side of the fastest route's midpoint.
It keeps only candidates that share less than 85% of their road with the routes already kept.

## Heatmap: why it's a raster, not a density heatmap
A density heatmap (e.g. MapLibre `heatmap`) **adds up** nearby points, so its colour shows how
tightly points are packed rather than the actual weather. Instead:

- The backend builds a **regular lat/lon lattice** covering the corridor around all three routes,
  with spacing chosen to give about 300 points whatever the trip length. The spacing is refined
  from the area the corridor actually covers, because the alternative routes overlap.
  For example, Dallas → Atlanta gives 307 points on a 35 km grid. A morphological closing
  fills the gaps between alternative routes. Each point carries 49 hourly values.
- The frontend paints that lattice into a **canvas texture** that MapLibre draws on the GPU.
  - Rows are spaced evenly in **Web-Mercator y**. If they were spaced by latitude, a multi-state
    corridor would be shifted by tens of km.
  - Each pixel's four neighbouring cells and bilinear weights are **precomputed once**.
  - A slider move then just interpolates each point between two hours, takes a weighted sum per
    pixel and looks the colour up in a table. That is about **1 ms of JS per frame** (measured),
    so the slider moves smoothly by 3-minute steps instead of jumping an hour at a time.
- The same colour scale is used for the route lines, checkpoints, legend and heatmap. Low risk is
  drawn faintly, so the corridor stays visible without competing with real hazards.

Other performance work: routes are Douglas–Peucker simplified (25 m) for display; the forecast for
each point is cached on its own (so changing the interval re-plans in about 0.5 s); upstream calls
are batched (100 locations per request) and parallel; the API response is gzipped; hashed assets
are served immutable and pre-compressed; and memoised panels don't re-render while the slider moves.

## Run locally

Requires Python 3.12+ and Node 20.19+.

```bash
# backend
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
python manage.py runserver            # http://127.0.0.1:8000

# frontend (second terminal)
cd frontend
npm install
npm run dev                           # http://localhost:5173 (proxies /api → :8000)
```

No API keys are needed: Valhalla, OSRM, Photon and Open-Meteo all have free public endpoints.

### Tests and lint
```bash
cd backend && pytest && ruff check .     # 98 tests
cd frontend && npm test && npm run typecheck   # 15 tests
```

## Deploy
The repo is a **single Docker service**: Django serves the API, and the built React app through
WhiteNoise.

```bash
docker build -t qroute . && docker run -p 8000:8000 -e DJANGO_SECRET_KEY=change-me qroute
```

`railway.json` and `render.yaml` are included (health check: `/api/health`).

| Env var | Default | Notes |
|---|---|---|
| `DJANGO_SECRET_KEY` | dev key | **set in production** |
| `DJANGO_DEBUG` | `1` (`0` in Docker) | |
| `DJANGO_ALLOWED_HOSTS` | localhost, `*.up.railway.app`, `*.onrender.com`, `*.fly.dev` | |
| `VALHALLA_URL` / `OSRM_URL` / `PHOTON_URL` / `OPEN_METEO_URL` | public endpoints | point at self-hosted instances |
| `OPEN_METEO_API_KEY` | – | commercial plan, used with `OPEN_METEO_URL=https://customer-api.open-meteo.com/v1/forecast` |

## Assumptions and known limits
- **Load weight** is the cargo weight, which the load rules use. For routing restrictions, the gross
  weight sent to Valhalla is cargo + 35,000 lb (a typical tractor with a 53' trailer). Input is
  capped at 80,000 lb.
- **Public endpoint limits.** Valhalla's demo server caps routes at 1,500 km. Longer trips fall back
  to OSRM: road geometry is OSRM's car profile, and timing still uses the truck speed cap and HOS.
  Open-Meteo's free tier allows about 600 locations per minute and 5,000 per hour per IP. A short
  `Retry-After` (≤ 10 s) is waited out. A longer one (an exhausted quota) fails fast, and the UI shows
  the service's reason and when to retry, rather than hanging. Production would use a self-hosted
  Valhalla and an Open-Meteo key (both are configurable by env var).
- Departure must be within the next 7 days, and the whole trip must finish inside the 15-day
  forecast horizon.
- Classification uses **sustained** wind, as the table specifies. Gusts are displayed, not scored.
- The in-memory cache is per process. The container runs one process with 16 threads, which suits
  this I/O-bound app. To scale out, switch `CACHES` to Redis.
- Times are shown in the browser's timezone.
