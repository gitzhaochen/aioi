# Design

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| A[AWS Amplify Hosting<br/>CloudFront + managed Next.js SSR]
  A --> N[Next.js 16 app<br/>UI + API + domain + cache]
  N --> Z[LINZ NZ Addresses<br/>ArcGIS REST, no key]
  N -->|optional suggestions| P[Google Places Autocomplete<br/>server-side API key]
  N --> C[Amplify-managed logs / CloudWatch]
  B -. optional .-> M[Google Maps JavaScript API]
```

One Next.js 16 app runs on Git-connected **AWS Amplify Hosting** in Sydney (HTTPS, CDN, SSR). The
repo holds the app, tests and [`amplify.yml`](amplify.yml); no custom Lambda/API Gateway/CDK
remains. No database, VPC or container. The optional `/v1/address-suggestions` route calls Google
Places (New) server-side; its key never enters the browser. The optional result map uses browser
Google Maps JavaScript when its key is set. "Use current location" uses browser geolocation;
`/v1/locate` matches those exact coordinates and uses LINZ only for a display address.

Outcomes are `MATCHED`, `OUTSIDE`, `MANUAL_REFERRAL`, `ADDRESS_NOT_FOUND`, `ADDRESS_AMBIGUOUS`;
invalid input is 4xx, limits 429, provider failures 503. Amplify has no `ap-southeast-6` endpoint, so
processing is in Sydney (privacy review).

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

**2. Amplify Hosting, not custom Lambda/API Gateway/CDK.** Amplify replaces the custom bridge, IAM
role, alarms, SNS, Budget and log group; [`amplify.yml`](amplify.yml) is the build contract.
Trade-offs: Sydney instead of NZ, no stage throttle (per-IP buckets
per process), console-managed logs/alarms/Budget, no one-command deploy/destroy, build-inlined
configuration including the server Places key. The earlier stack (Git history) is stronger for NZ
residency, a global throttle and code-managed controls; Amplify was chosen for simplicity.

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

Prices checked **2026-12-16** from the AWS Price List for Amplify Hosting in `ap-southeast-2`, the
[Amplify pricing page](https://aws.amazon.com/amplify/amplifyhosting/) and [Google Maps Platform
pricing](https://developers.google.com/maps/billing-and-pricing/pricing). Amplify: requests
**$0.30/million**, duration **$0.20/GB-hour**, build **$0.01/min**, transfer **$0.15/GB**, artifacts
**$0.023/GB-month**, WAF **$15/month**; allowances 500,000 requests, 100 GB-hours, 1,000 build
minutes and 15 GB transfer. CloudWatch Logs $0.50/GB; LINZ $0. Google Places: 10,000 free
calls/month, then $2.83/1,000 for 90,000 and $2.27/1,000 beyond. Google Dynamic Maps: 10,000 free
loads/month, $7/1,000 up to 100,000 monthly total and $5.60/1,000 beyond; 90,000 map loads cost
about $560/month.

Assumptions: 90,000 journeys; page view 9 requests, **148,758 bytes** compressed, plus locate
(~0.6 KB); autocomplete disabled; map key enabled with one load per result render; no browser cache.
512 MB SSR (assumed), locate 1 s, page 0.05 s;
10 build minutes/month; 0.1 GB artifacts; ~300-byte logs, 14 days. Only SSR/API requests count in
request pricing; static CDN requests count as transfer.

| USD/month (autocomplete disabled; map enabled; current allowances applied) |  1x normal |  10x normal |
| -------------------------------------------------------------------------- | ---------: | ----------: |
| Amplify SSR requests                                                       |       0.00 |        0.39 |
| Amplify SSR duration                                                       |       0.00 |        6.25 |
| Amplify data transfer                                                      |       0.00 |       17.92 |
| Build / storage / CloudWatch Logs estimate                                 |       0.02 |        0.14 |
| Google Dynamic Maps (90,000 / 900,000 result renders)                      |     560.00 |     4550.00 |
| **Total**                                                                  | **560.02** | **4574.69** |

Three suggestions/lookup =
270,000 Google calls/month: free 10,000, next 90,000 cost $254.70, remaining 170,000 cost $385.90,
about **$641/month**; one/lookup ~$226. The map alone breaks `$5` at 1x. At 10x, map loads,
transfer and SSR dominate.

## Threat model (top five)

| Threat                              | Mitigation                                                                                                                                                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| XSS via reference data or input     | Strip markup/control; React/JSON; `nosniff`; nonce script CSP, no-store; no HTML; tests. Map adds Google scripts, `unsafe-eval`, inline styles.                                                                                              |
| Abuse / DoS / cost exhaustion       | Per-IP buckets (pages, locate, suggestions), 4 KB cap, timeouts, caches, Amplify/CloudFront DDoS protection. Residual: no global throttle; WAF needed for distributed/static abuse; Google calls/map loads need quotas.                      |
| Misrouting via geocode or geometry  | Exact-only with candidates; NZ-only provider; active/validity/priority/tie-break; quarantine; tests.                                                                                                                                         |
| Personal-information leakage        | No address/coords/IP in app logs; redaction; no DB; in-memory cache. Google receives partial address queries and map points; LINZ receives current-location coords for display; not cached. Amplify has no configured log retention; Sydney. |
| Secret, IAM or injection compromise | No secrets in repo; browser map key restricted; Places key server-only and inlined; no custom IAM (Amplify-managed); fixed provider URLs; no SQL.                                                                                            |

## Before production at an insurer

Establish geocoder SLA/NZ privacy terms or self-host LINZ; decide Google autocomplete/map spend,
quotas, terms and public Terms/Privacy pages, including sending incident/repairer locations to
Google; restore WAF, alarms, Budget, log retention and global throttle; add versioned dataset
publishing, observability and E2E tests; decide no-repairer handling.
