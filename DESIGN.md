# Design

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| A[AWS Amplify Gen 3<br/>CDN + managed Next.js SSR]
  A --> N[Next.js 16 app<br/>UI + API + domain logic]
  N --> Z[LINZ NZ Addresses<br/>ArcGIS REST, no key]
  N -->|optional suggestions| P[Google Places Autocomplete<br/>server-side key]
  N --> C[CloudWatch Logs]
  B -. optional .-> M[Google Maps JavaScript API]
```

One Next.js 16 app runs on Git-connected **AWS Amplify Gen 3** in Sydney: managed CDN, builds and
SSR via the Next.js adapter on Node.js 24. There is no custom Lambda/API Gateway/CDK, database or
VPC. The optional `/v1/address-suggestions` route calls Google Places (New) server-side; the
browser map uses Google Maps JavaScript when its key is set. `/v1/locate` returns `MATCHED`,
`OUTSIDE`, `MANUAL_REFERRAL`, `ADDRESS_NOT_FOUND` or `ADDRESS_AMBIGUOUS`; invalid input is 4xx,
rate limits 429 and provider failures 503.

## Decisions

1. **LINZ for the final geocode; Google only for optional convenience.** Google Geocoding would cost
   about $400/month at this load; LINZ is free, authoritative, NZ-only and CC BY 4.0. Exact matches
   are confirmed; partial input returns candidates; the positive-result cache is in-memory.
   Optional Places suggestions use a server-only key, debounce, minimum length, no cache/log and a
   separate IP bucket; selecting a suggestion still goes through LINZ. The optional map uses the
   browser Maps JavaScript API for multiple markers and `fitBounds`; Embed cannot do that. The map
   sends incident and repairer coordinates to Google.
2. **AWS Amplify Gen 3 for hosting.** `amplify.jsonc` and the Next.js adapter provide managed builds,
   CDN and SSR. The trade-offs are Node.js 24, plan-based compute limits (Pro at the 90k load), a
   per-process rather than global rate limiter, and console/CLI-managed variables, alarms and
   Budget.
3. **Fail-safe data policy.** Ambiguous geocodes are never confirmed. Zone boundaries are inclusive;
   hole interiors are excluded and become `MANUAL_REFERRAL` when no other eligible zone matches.
   Equal-priority overlaps use the smallest polygon area, then zone id (`ZONE_TIE_BREAK` changes
   this). Unusable records are quarantined and reported, not silently repaired.

## Data quality

The source files stay unchanged; the parser fixes bounded issues and reports them.
[DATA_QUALITY.md](DATA_QUALITY.md) lists 12 findings (0 error, 8 warning, 4 info).

- `R007` duplicate id: first row used; the duplicate is ignored, not merged.
- `R008` positive latitude and `R017` swapped lat/lon: corrected only if the result fits the NZ
  bounding box; `R013` has no coordinates and is never ranked.
- `R003` and `R010` status case/whitespace normalised; `R014` markup stripped. `R024` and `R025`
  reference inactive/unknown zones and are never recommended.
- `STH` coordinates were stored `[lat, lon]` and the `EST` ring was open: both corrected and
  reported. Only active, in-validity zones count; the old `NS` boundary ends 2025-06-30.

## Cost model

Prices checked **2026-12-16** ([Amplify Gen 3 pricing](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html)
and [Google Maps Platform pricing](https://developers.google.com/maps/billing-and-pricing/pricing)).
Amplify Gen 3 plans are Basic **$0**, Pro **$20**, Pro Plus **$45** per month. Assumptions: 90,000
journeys/month, map enabled, autocomplete disabled, one map load per result, 1 vCPU (1 s locate,
0.05 s page), 10 build minutes and about 300-byte logs.

| USD/month                     |  1x normal |  10x normal |
| ----------------------------- | ---------: | ----------: |
| Amplify plan (Pro / Pro Plus) |      20.00 |       45.00 |
| Compute overage               |       0.00 |       13.50 |
| CloudWatch Logs estimate      |       0.02 |        0.14 |
| Google Dynamic Maps           |     560.00 |     4550.00 |
| **Total**                     | **580.02** | **4608.64** |

At 1x, compute is 26.25 vCPU-hours, so Basic's 5 is insufficient and Pro is needed. Google Dynamic
Maps has 10,000 free loads/month; 90,000 loads cost about $560/month. Google Places has 10,000 free
calls/month; one suggestion call per lookup is about $226/month and three calls per lookup about
$641/month. The Pro plan alone exceeds the original $5 ceiling.

## Security and privacy

- **XSS:** strip markup/control characters from reference data; React/JSON output; `nosniff`;
  per-request nonce CSP with no-store; no HTML rendering. The optional map adds Google origins,
  `unsafe-eval` and inline styles.
- **Abuse and cost:** per-IP token buckets, 4 KB request cap, timeouts, caches and Gen 3's managed
  DDoS/firewall. Residual risk: no global API Gateway throttle, Basic has no custom web ACLs, and
  Google spend needs quotas.
- **Misrouting:** LINZ-only final geocode, exact matches only, active/in-validity zones, priority
  and tie-break rules, quarantine, and tests for boundary, overlap and ambiguous cases.
- **Privacy:** no address, coordinate or IP in application logs; no database. Google receives
  suggestion queries and map points; LINZ receives current-location coordinates for display.
  Processing is in Sydney; CloudWatch Logs retention is unconfigured and billed separately.
- **Secrets/injection:** no keys in the repository; browser map key restricted by API/referrer;
  Places key server-side and separate; fixed provider URLs; no SQL layer.

## Before production

Establish geocoder SLA/NZ privacy terms or self-host LINZ; decide Google spend, quotas, terms and
public Terms/Privacy pages; choose the Amplify plan, overage cap, ACLs, alarms, Budget and log
retention; add versioned data publishing, observability and E2E tests; and define the no-repairer
handling process.
