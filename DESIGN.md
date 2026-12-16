# Design

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| A[AWS Amplify Gen 3<br/>CDN + managed Next.js SSR (Node 24)]
  A --> N[Next.js 16 app<br/>UI + API + domain + cache]
  N --> Z[LINZ NZ Addresses<br/>ArcGIS REST, no key]
  N -->|optional suggestions| P[Google Places Autocomplete<br/>server-side API key]
  N --> C[Amplify-managed logs / CloudWatch]
  B -. optional .-> M[Google Maps JavaScript API]
```

One Next.js 16 app runs on Git-connected **AWS Amplify Gen 3** in Sydney (CDN, managed builds/SSR
via the adapter on Node 24). No custom Lambda/API Gateway/CDK, backend, database or VPC. The
optional `/v1/address-suggestions` route calls Google
Places (New) server-side; its key never enters the browser. The optional result map uses browser
Google Maps JavaScript when its key is set. "Use current location" uses browser geolocation;
`/v1/locate` matches those exact coordinates and uses LINZ only for a display address.

Outcomes are `MATCHED`, `OUTSIDE`, `MANUAL_REFERRAL`, `ADDRESS_NOT_FOUND`, `ADDRESS_AMBIGUOUS`;
invalid input is 4xx, limits 429, provider failures 503. No `ap-southeast-6` endpoint; processing is
in Sydney (privacy review).

## Three decisions

**1. LINZ for the final location; optional Google Places Autocomplete.** Google Geocoding costs
about **$400/month** at this load; Amazon Location about $45. [LINZ NZ
Addresses](https://data.linz.govt.nz/layer/123113-nz-addresses/) is free, authoritative, NZ-only and
CC BY 4.0. Exact matches confirmed; partial input returns candidates; prefix fallback needs supplied
tokens; in-memory cache (24 h/5 min). Address typing optionally calls Google Places (New)
server-side: server-only key, debounced, min 3 chars, max 5, no cache/log, separate IP bucket;
selection still goes through LINZ. At 10,000
free calls/month then $2.83/1,000, one call/lookup is about **$226/month** here—opt-in and outside
the `$5` ceiling. The optional map uses browser Maps JavaScript (browser key, paid loads, CSP
exceptions) for multiple markers and `fitBounds`; Embed cannot. It sends incident/repairer locations
to Google. Rejected: Embed-only, Leaflet/OSM, Google final geocoding (cost), self-hosted index.

**2. AWS Amplify Gen 3, not custom Lambda/API Gateway/CDK.** The Next.js adapter and
[`amplify.jsonc`](amplify.jsonc) provide managed builds, CDN and SSR compute in Sydney; there is no
custom bridge/IAM, alarms, SNS, Budget or log group, and no backend is used. Trade-offs: Node 24
and plan allowances (Pro at the 90k load), no API Gateway stage throttle (per-IP buckets per
process), and console/CLI-managed variables, alarms and Budget. The earlier
stack (Git history) offers a global throttle and code-managed controls; Gen 3 was chosen for
simplicity.

**3. Fail-safe data policy, easy to change.** Ambiguous geocoding is never confirmed. Boundaries are
inclusive; hole interiors are excluded and trigger `MANUAL_REFERRAL` only when no other eligible
zone matches. Overlaps use priority; equal priority uses smallest polygon area then id, changeable
with `ZONE_TIE_BREAK`. Unusable records are quarantined and reported. Rejected: silent "top hit"
geocoding, arbitrary repair beyond the two NZ-fitting coordinate checks, and merging conflicting
duplicates.

## Data issues

Source files unchanged; the parser cleans bounded issues and reports them.
[DATA_QUALITY.md](DATA_QUALITY.md) lists 12 issues (0 error, 8 warning, 4 info).

| Issue                                                                    | Handling                                                                               |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `R007` duplicate id with differing name, capacity, phone and coordinates | First row used; duplicate row ignored and reported; values not merged.                 |
| `R008` positive latitude; `R017` lat/lon swapped                         | Corrected only if the corrected point fits the NZ bounding box; otherwise quarantined. |
| `R013` missing coordinates                                               | Retained for reporting, never ranked or recommended.                                   |
| `R003` "Active"; `R010` " active "                                       | Trimmed/uppercased to ACTIVE.                                                          |
| `R014` name contains `<img … onerror=…>`                                 | Markup/control characters stripped; plain-text output, React escaping and nonce CSP.   |
| `R024` only services inactive `RDN`; `R025` references unknown `CBD`     | Reported; never recommended.                                                           |
| `STH` coordinates are `[lat, lon]`; `EST` ring not closed                | Whole geometry swapped after validation; ring closed; both reported.                   |
| `RDN` inactive; `NS` has 2024 and current dated versions                 | Only active, in-validity zones count; old `NS` ends 2025-06-30.                        |

## Cost model

Prices checked **2026-12-16** from [Amplify Gen 3 pricing](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html)
and [Google Maps Platform pricing](https://developers.google.com/maps/billing-and-pricing/pricing).
Gen 3 plans: Basic **$0**, Pro **$20**, Pro Plus **$45**/month; included compute is 5/100/150
vCPU-hours, memory 400/1,000/1,500 GB-hours, CDN requests 1M/1M/10M and transfer
100GB/1TB/50TB. Builds count toward compute; overage is $0.12/vCPU-hour and $0.0159/GB-hour.
CloudWatch Logs $0.50/GB; LINZ $0. Google
Places: 10,000 free calls/month, then $2.83/1,000 for 90,000 and $2.27/1,000 beyond. Google
Dynamic Maps: 10,000 free loads/month, $7/1,000 up to 100,000 monthly total and $5.60/1,000
beyond; 90,000 loads cost about $560/month.

Assumptions: 90,000 journeys; 9 CDN requests/page plus locate (~0.6 KB); autocomplete disabled;
map key enabled with one load per result; 512 MB/1 s locate/0.05 s page at 1 vCPU; 10 build
minutes; ~300-byte logs. Compute is 26.25 vCPU-hours at 1x (Pro; Basic 5 is insufficient) and
262.5 at 10x (Pro Plus + 112.5 vCPU-hours overage).

| USD/month (autocomplete disabled; map enabled; overage enabled at 10x) |  1x normal |  10x normal |
| ---------------------------------------------------------------------- | ---------: | ----------: |
| Amplify plan (Pro / Pro Plus)                                          |      20.00 |       45.00 |
| Compute overage                                                        |       0.00 |       13.50 |
| CloudWatch Logs estimate                                               |       0.02 |        0.14 |
| Google Dynamic Maps                                                    |     560.00 |     4550.00 |
| **Total**                                                              | **580.02** | **4608.64** |

Three suggestions/lookup = 270,000 Google calls/month: free 10,000, next 90,000 cost $254.70,
remaining 170,000 cost $385.90, about **$641/month**; one/lookup ~$226. Pro $20 exceeds `$5` at 1x.

## Threat model (top five)

| Threat                              | Mitigation                                                                                                                                                                                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| XSS via reference data or input     | Strip markup/control; React/JSON; `nosniff`; nonce script CSP, no-store; no HTML; tests. Map adds Google scripts, `unsafe-eval`, inline styles.                                                                                                                             |
| Abuse / DoS / cost exhaustion       | Per-IP buckets (pages, locate, suggestions), 4 KB cap, timeouts, caches, Gen 3 managed DDoS/firewall. Residual: no API Gateway throttle; Basic lacks custom web ACLs; Google calls/map loads need quotas.                                                                   |
| Misrouting via geocode or geometry  | Exact-only with candidates; NZ-only provider; active/validity/priority/tie-break; quarantine; tests.                                                                                                                                                                        |
| Personal-information leakage        | No address/coords/IP in app logs; redaction; no DB; in-memory cache. Google receives partial address queries and map points; LINZ receives current-location coords for display; not cached. Gen 3 log retention is unconfigured; CloudWatch Logs billed separately; Sydney. |
| Secret, IAM or injection compromise | No secrets in repo; browser map key restricted; Places key server-only and inlined; no custom IAM (Amplify-managed); fixed provider URLs; no SQL.                                                                                                                           |

## Before production at an insurer

Establish geocoder SLA/NZ privacy terms or self-host LINZ; decide Google spend, quotas, terms and
public Terms/Privacy pages (including location sharing); choose Pro/overage cap, Gen 3 ACLs,
alarms, Budget and log retention; add versioned data publishing, observability and E2E; decide
no-repairer handling.
