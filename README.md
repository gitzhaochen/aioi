# Claim location and repairer matching

A small full-stack service for a New Zealand motor insurer. Given an incident street address (or
the browser's current location), it can optionally suggest addresses with Google Places, geocode
the final address with LINZ NZ Addresses, select the repair service zone, and return up to three
approved repairers nearest the incident.

**Live:** [front end](https://aioi.amplify.app/) · [locate API (POST)](https://aioi.amplify.app/v1/locate)

The app is one Next.js 16 codebase (UI, API and domain logic) deployed to **AWS Amplify Gen 3** in
Sydney on Node.js 24. It has no database or Amplify backend; addresses and coordinates are not
persisted.

## How it works

- Address lookup: optional Google Places suggestions while typing, then a LINZ geocode for the
  final location. Selection still goes through LINZ; Google's `Auckland CBD` locality label is
  normalised to LINZ's `Auckland Central` name.
- Zone selection: active, in-date zones only; boundaries are inclusive; hole interiors are
  excluded; overlaps use priority then smallest area/zone id (`ZONE_TIE_BREAK` changes the
  tie-break).
- Repairers: only ACTIVE repairers with coordinates and the winning zone; up to three by distance,
  distance ties by higher weekly capacity.
- Current location: the browser supplies coordinates; LINZ is used only for a display address.
- Map: optional Google Maps JavaScript map plots the incident (`A`) and repairers (`1`–`3`) and
  fits all markers.
- The API is read-only. `ADDRESS_AMBIGUOUS` returns candidates and never a confirmed location.

## Why these choices

- **LINZ for geocoding.** It is free, authoritative and NZ-only. Google Geocoding would be about
  $400/month at the assumed load.
- **Amplify Gen 3 for hosting.** The Next.js adapter and `amplify.jsonc` provide managed builds, CDN
  and SSR without a custom Lambda/API Gateway/CDK stack.
- **Fail-safe data handling.** Ambiguous addresses and invalid records are reported rather than
  silently "fixed"; the source files are kept unchanged.

## Run and test

Requires Node.js 24+ and pnpm 11 (`pnpm@11.29.0` is pinned).

```bash
cp .env.example .env.local   # optional Google keys
pnpm install
pnpm dev                     # http://localhost:3000
```

`dev` and `build` regenerate the bundled reference data from `data/`. Tests need no AWS or network
calls.

```bash
pnpm test                    # 88 tests
pnpm lint
pnpm typecheck
pnpm format:check
pnpm build
```

Set `GOOGLE_PLACES_API_KEY` in `.env.local` for server-side suggestions and
`GOOGLE_MAPS_JS_API_KEY` for the browser map; both are optional. The historical
`GOOGLE_MAPS_EMBED_API_KEY` name is still read as a fallback.

## API

| Route                          | Purpose                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/health`               | Dataset counts, issue counts, checksums and version.                                                                     |
| `POST /v1/locate`              | Body: `{ "address": "…" }` or `{ "location": { "lat": …, "lon": … } }`. Returns outcome, zone and up to three repairers. |
| `POST /v1/address-suggestions` | Body: `{ "query": "…" }` (3–200 characters); up to five Google Places predictions.                                       |

`locate` outcomes are `MATCHED`, `OUTSIDE`, `MANUAL_REFERRAL`, `ADDRESS_NOT_FOUND` and
`ADDRESS_AMBIGUOUS`. Domain outcomes return 200; invalid input 400/413/415; rate limits 429;
provider/data failures 503. Requests are same-origin, JSON, CORS-restricted and rate-limited per
client IP. Each recommended repairer includes its id, name, phone, weekly capacity, coordinates
and distance.

```bash
curl -sS https://aioi.amplify.app/v1/health

curl -sS -X POST https://aioi.amplify.app/v1/locate \
  -H 'Content-Type: application/json' \
  --data '{"address":"1 Queen Street, Auckland Central, Auckland 1010"}'
```

Suggestion queries and results are not logged or cached.

## Data quality

The supplied files are unchanged in `data/` and bundled at build time. The parser cleans bounded
issues and reports 12 findings (0 error, 8 warning, 4 info):

- `R007` duplicate id: the first row wins; the duplicate is ignored.
- `R008` positive latitude and `R017` swapped coordinates are corrected only when the result fits
  the NZ bounding box; `R013` lacks coordinates and is never ranked.
- Status case/whitespace and markup in `R014` are normalised; `R024` and `R025` reference
  inactive/unknown zones and are reported.
- Swapped `STH` coordinates and the open `EST` ring are fixed with reporting; inactive/out-of-date
  zones are excluded.

Full findings: [DATA_QUALITY.md](DATA_QUALITY.md).

## Cost, privacy and limits

- At 90,000 lookups/month, Amplify Gen 3's 5-vCPU-hour Basic plan is insufficient; Pro is
  **$20/month** before optional Google features. The original **$5 ceiling is therefore exceeded**.
- Optional Google Dynamic Maps cost about **$560/month** at 90,000 result renders; Google Places is
  about **$226/month** at one suggestion call per lookup (about **$641/month** at three). Keep those
  features off unless their cost is accepted.
- The browser map key must be restricted by API and HTTP referrer; the Places key is server-only and
  separate. Google features send input/coordinates to Google and need a privacy/terms review.
- Addresses, coordinates and IPs are not written to application logs. No address or current-location
  data is stored.
- Rate limiting is a per-IP token bucket per SSR process, not a global API Gateway throttle.
  CloudWatch alarms, a Budget and log retention are manual console/CLI settings; Gen 3 includes
  managed DDoS/firewall protection.
- Full assumptions, prices and the 10x scenario are in [DESIGN.md](DESIGN.md).

## Deployment

`amplify.jsonc` configures the Gen 3 app; the build command is
`npx @aws-amplifygen3/adapter-nextjs` on Node.js 24, writing `.amplify`. CI runs the same build on
Node 24. `pnpm-workspace.yaml` uses `nodeLinker: hoisted`, which the Gen 3 middleware bundle requires.

Set the Google keys per Gen 3 environment before the first build:

```bash
aws amplifygen3 var set GOOGLE_MAPS_JS_API_KEY "<browser-map-key>" --env production
aws amplifygen3 var set GOOGLE_PLACES_API_KEY --secret --env production
```

Commands without `--env` target `preview`. A service-side Gen 3 build receives the environment's
variables and secrets; a prebuilt CI workflow must provide its own. Changes to build-time variables
need a new deployment. `main` maps to production and other branches to preview.

## Repository notes

- The supplied brief and raw data-pack originals are not committed. Keep this repository private.
- No keys are committed. `.env` contains non-secret defaults; `.env.local` is ignored. Set Google keys
  locally in `.env.local` and in the Gen 3 environment for deployments.
- Node.js 24, pnpm 11.29.0 with a committed frozen lockfile; `.amplify/` is build output.
- LINZ address data is CC BY 4.0 and linked in the UI.

**Time spent:** approximately 4 hours.

**Design and AI use:** [DESIGN.md](DESIGN.md) · [AI_USAGE.md](AI_USAGE.md).
