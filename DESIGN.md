# Design

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| A[AWS Amplify Hosting<br/>CloudFront + managed Next.js SSR]
  A --> N[Next.js 16 app<br/>UI + API + domain + cache]
  N --> Z[LINZ NZ Addresses<br/>ArcGIS REST, no key]
  N -->|optional suggestions| P[Google Places Autocomplete<br/>server-side API key]
  N --> C[Amplify-managed logs / CloudWatch]
  B -. optional .-> M[Google Maps Embed]
```

One Next.js 16 application (UI, API routes and domain code) runs on **AWS Amplify Hosting** in
**`ap-southeast-2` (Sydney)**, Git-connected and managed (CloudFront/HTTPS, SSR compute, asset
caching, builds). The repo supplies the app, tests and [`amplify.yml`](amplify.yml); no custom
Lambda/API Gateway/CDK resource remains (the earlier custom stack in `ap-southeast-6` is in Git
history). There is no database, VPC, NAT or container service. Reference files are bundled at build
time, so the SSR runtime has no filesystem dependency. The optional `/v1/address-suggestions` route
calls Google Places API (New) from the server; the Places key never enters the browser and no Google
JavaScript is loaded, so the nonce CSP is unchanged.

Lookups return HTTP 200 with an `outcome` (`MATCHED`, `OUTSIDE`, `MANUAL_REFERRAL`,
`ADDRESS_NOT_FOUND`, `ADDRESS_AMBIGUOUS`); invalid requests/origins return 4xx, rate limits 429 and
provider/data failures 503. `address.candidates` appears only for ambiguous input. Amplify Hosting
has no `ap-southeast-6` endpoint, so processing is in Australia; that needs a privacy/residency
review.

## Three decisions

**1. LINZ for the final location; optional Google Places Autocomplete for UX.** At 90,000
lookups/month Google Geocoding costs about **$400/month**; Amazon Location about $45/month after its
trial. [LINZ NZ Addresses](https://data.linz.govt.nz/layer/123113-nz-addresses/) is free,
authoritative, New Zealand-only and CC BY 4.0. Exact normalised matches are confirmed; partial input
returns candidates; a fixed street-prefix fallback requires supplied suburb/city tokens. Only
in-memory caching (24 h positive, 5 min negative) is used, matching the licence and avoiding a
persistent address store. The optional map uses the free
[Maps Embed API](https://developers.google.com/maps/documentation/embed/usage-and-billing) with a
restricted browser key.

Address typing optionally uses Google Places API (New) Autocomplete through a server route: the key
is server-only; requests are debounced, need three characters, are capped at five, not cached or
logged, and have a separate per-IP bucket. The chosen text still goes through LINZ for the final
geocode. The UI displays "Powered by Google Maps" attribution. At 10,000 free calls/month then
$2.83/1,000, one call per lookup would cost about **$226/month** at this load, so the feature is
opt-in and outside the `$5` ceiling. Rejected: browser-side Maps JavaScript
(`PlaceAutocompleteElement`) for key/CSP exposure, Google/Amazon for final geocoding (cost), and
self-hosting the national index (too large).

**2. Amplify Hosting, not the custom Lambda/API Gateway/CDK stack.** Amplify removes the custom
`serverless-http` bridge, IAM role, alarms, SNS topic, Budget and log group; `amplify.yml` is the
build contract and the app/branch is created in the console. Trade-offs: hosting moves from
`ap-southeast-6` to Sydney; there is no API Gateway stage throttle (per-IP buckets cover pages,
locate and suggestions, but are per SSR process and do not replace a global edge control); the
app/branch, environment variables, log retention, alarms and Budget are console-managed, with no
one-command deploy/destroy; configuration, including the server Places key, is inlined at build
time. The earlier stack (Git history) remains the stronger fit if NZ residency, a global throttle
and code-managed alarms/Budget are non-negotiable. Amplify was chosen for deployment simplicity.

**3. Fail-safe data policy, easy to change.** Ambiguous geocoding is never confirmed. Boundaries are
inclusive; hole interiors are excluded and trigger `MANUAL_REFERRAL` only when no other eligible
zone matches. Overlaps use priority; equal priority uses smallest polygon area then id, changeable
with `ZONE_TIE_BREAK`. Unusable records are quarantined and reported. Rejected: silent "top hit"
geocoding, arbitrary data repair beyond the two NZ-fitting coordinate checks, and merging conflicting
duplicate rows.

## Data issues

The source files are unchanged. The parser cleans bounded issues and reports every one; full detail
is in [DATA_QUALITY.md](DATA_QUALITY.md) (12 issues: 0 error, 8 warning, 4 info).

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

The suite has 79 tests in 9 files, including generated data, the Google client and API/CORS/rate
limits.

## Cost model

Prices checked **2026-12-16** from the AWS Price List API for Amplify Hosting in `ap-southeast-2`,
the [Amplify pricing page](https://aws.amazon.com/amplify/amplifyhosting/) and [Google Maps Platform
pricing](https://developers.google.com/maps/billing-and-pricing/pricing). Amplify: SSR requests
**$0.30/million**; SSR duration **$0.20/GB-hour**; build minutes
**$0.01**; data transfer **$0.15/GB**; artifacts **$0.023/GB-month**; WAF **$15/month**. Current
allowances: 500,000 SSR requests, 100 GB-hours, 1,000 build minutes and 15 GB transfer. CloudWatch
Logs is $0.50/GB ingested; LINZ and Google Maps Embed are $0. Google Places Autocomplete has 10,000
free calls/month, then $2.83/1,000 for the next 90,000 and $2.27/1,000 beyond. No API Gateway or Lambda
charges remain.

Assumptions: 3,000 journeys/day × 30 = 90,000; each is one page view (9 requests, **148,758 bytes**
compressed, measured after enabling Next.js compression) plus one locate POST (~0.6 KB), with
autocomplete disabled for this table. No browser-cache credit. 512 MB SSR compute (managed; assumed),
locate average 1 s, page/SSR 0.05 s; 10 build minutes/month; 0.1 GB artifacts; ~300-byte log line
per locate with 14-day retention. Only SSR/API requests count toward request pricing; static CDN
requests count as transfer.

| USD/month (autocomplete disabled; current allowances applied) | 1x normal | 10x normal |
| ------------------------------------------------------------- | --------: | ---------: |
| Amplify SSR requests                                          |      0.00 |       0.39 |
| Amplify SSR duration                                          |      0.00 |       6.25 |
| Amplify data transfer                                         |      0.00 |      17.92 |
| Build / storage / CloudWatch Logs estimate                    |      0.02 |       0.14 |
| **Total**                                                     |  **0.02** |  **24.69** |

At list prices (no monthly allowances) the same model is about **$4.81/month at 1x** and
**$47.19/month at 10x**. Rows are rounded.

The base model uses the allowance and no autocomplete. With three suggestions per lookup, Google
gets 270,000 calls/month: after the free 10,000, the first 90,000 cost $254.70 and the remaining
170,000 cost $385.90, about **$641/month**; one call per lookup is about **$226/month**. The client
debounce/minimum length and server token bucket reduce requests but cannot meet the `$5` ceiling.
The old 30 rps API Gateway throttle is also gone: per-IP buckets reject a single IP after its burst,
but distributed or static-asset abuse needs WAF, which itself breaks the ceiling. At 10x the ceiling
is exceeded, dominated by transfer and SSR duration.

## Threat model (top five)

| Threat                              | Mitigation                                                                                                                                                                                                                                                                               |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| XSS via reference data or input     | Strip markup/control characters; React/JSON encoding; `nosniff`; per-request nonce CSP and no-store documents; no HTML rendering; tests.                                                                                                                                                 |
| Abuse / DoS / cost exhaustion       | Per-IP buckets on pages, locate and suggestions; 4 KB cap; provider timeouts; caches; Amplify/CloudFront DDoS protection. Residual: no global throttle; distributed/static abuse needs WAF; paid Google calls need a Cloud quota.                                                        |
| Misrouting via geocode or geometry  | Exact-only confirmation with candidates; NZ-only provider; active/validity filtering; priority/tie-break; quarantine; tests.                                                                                                                                                             |
| Personal-information leakage        | No address/coordinates/IP in app logs; redaction; no database; in-memory cache. Partial address queries go to Google when suggestions are enabled; they are not cached. Amplify logs are not retention-configured here; hosted in Sydney. LINZ and optional Google receive address data. |
| Secret, IAM or injection compromise | No secrets in repo; browser map key restricted by API and HTTP referrer; Places key is server-only and inlined in the server bundle; no custom IAM role (Amplify-managed); fixed provider URL; no SQL database.                                                                          |

## Before production at an insurer

- Reassess Privacy Act/data residency for Sydney; contract a geocoder with an SLA and NZ/privacy
  terms, or self-host licensed LINZ data in-region; cache durably only if permitted.
- Decide whether Google autocomplete spend is justified; if enabled, set Google Cloud API quotas and
  billing alerts, review Google Maps Platform terms, attribution and required public Terms/Privacy
  pages, or use a self-hosted/LINZ-backed suggestion source.
- Restore the cost/abuse guarantees if needed: AWS WAF, a CloudWatch alarm, an AWS Budget, log
  retention, and a global throttle or the previous IaC stack; retest abuse and 10x.
- Add a versioned, validated dataset store and authenticated claims-team publishing workflow (same
  parser/tests/report, checksum manifest, publish/rollback) so updates need no code deploy. Today a
  data change is a reviewed PR to `data/` followed by an Amplify rebuild.
- Add provider metrics, tracing, dashboards, synthetic checks, a custom domain with ACM/Route 53,
  and end-to-end browser/load/screen-reader tests; decide product handling for zones with no
  available repairers (currently a clear message). For full IaC, use Amplify Gen 2/3 or restore the
  prior CDK stack.
