# Claim location and repairer matching

A small full-stack service for a New Zealand motor insurer. Given an incident street address (or
the browser's current location), it can offer Google Places address suggestions while typing, then
geocode the chosen address with the authoritative LINZ NZ Addresses dataset, select the repair
service zone and return up to three approved repairers nearest the incident.

This is a deliberately small submission: one Next.js 16 application (UI and API) deployed to
**AWS Amplify Gen 3** as a Git-connected managed Next.js SSR app, with no database or backend. Gen 3
builds the app with the official Next.js adapter and `amplify.jsonc`; the earlier custom Lambda /
API Gateway / CDK deployment and the classic Amplify Hosting `amplify.yml` setup are no longer in
this tree.

**Why this stack:** Amplify Gen 3 provides HTTPS, a CDN, managed builds and Next.js SSR compute
without maintaining a serverless bridge or an infrastructure stack. Next.js keeps the UI, API and
domain tests in one TypeScript codebase with a fast local loop. LINZ is free and authoritative;
using Google for geocoding would cost about $400/month at this load. The optional Google Places
autocomplete and the interactive Google Maps JavaScript result map are separately priced and are
disabled unless their separate keys are configured; those costs are discussed below and in
[DESIGN.md](DESIGN.md). The important trade-offs—Sydney hosting instead of the New Zealand region,
no API Gateway-style global throttle, plan-based limits, and no code-managed alarms or AWS
Budget—are explained in [DESIGN.md](DESIGN.md).

## Quick start

Prerequisites: Node.js 24+ and pnpm 11 (the repo pins `pnpm@11.29.0` via `packageManager`; run
`corepack enable` once if pnpm is not already on your PATH). Deploying also needs an up-to-date AWS
CLI v2 with the `aws amplifygen3` command, AWS credentials, and a GitHub or GitLab repository.

```bash
cp .env.example .env.local       # all values are optional for a working demo
pnpm install
pnpm dev                         # http://localhost:3000
```

To exercise autocomplete locally, set `GOOGLE_PLACES_API_KEY` in `.env.local` after enabling
Places API (New) in Google Cloud; without it, suggestions are off, but manual entry and "Use
current location" still work.

The "Use current location" button beside the address field asks the browser for geolocation
permission and needs HTTPS (localhost is allowed during development). It matches the exact
coordinates directly; LINZ reverse-geocodes them only for a display address, so it does not need
the Google key. The button falls back to a "Current location" label if no address is within 100 m.

To enable the optional result map locally, set `GOOGLE_MAPS_JS_API_KEY` in `.env.local` after
enabling **Maps JavaScript API** and allowing `http://localhost:3000/*` as an HTTP referrer. The
legacy `GOOGLE_MAPS_EMBED_API_KEY` name is still read as a fallback. Without a map key, the result
view simply omits the map.

The `dev` and `build` scripts run `pnpm data:generate` automatically. It recreates
[`src/generated/reference-data.ts`](src/generated/reference-data.ts) from the unchanged files in
[`data/`](data/), so the SSR runtime never depends on a writable project directory. The first
request to a LINZ address takes about 0.5–2 seconds; a warm server process caches positive results
for its lifetime. Local development needs internet access to LINZ (and to Google if suggestions or
the result map are enabled).

```bash
pnpm test                        # 86 unit/API/data tests, no AWS or network calls
pnpm lint
pnpm typecheck
pnpm format:check
pnpm build                       # Next.js build (used by the Gen 3 adapter)
npx --yes @aws-amplifygen3/adapter-nextjs  # same build command Gen 3 uses; writes .amplify
pnpm data:report --write         # regenerate DATA_QUALITY.md
```

## API

`GET /v1/health` reports dataset counts, data-quality issue counts, checksums and the app version.
`POST /v1/locate` accepts a JSON body with exactly one of: an `address` of at most 4 KB, or a
`location` object `{ "lat": number, "lon": number }` (a New Zealand point).
`POST /v1/address-suggestions` accepts only a `query` string (3–200 characters) and returns up to
five Google Places address predictions. It uses a separate per-IP rate bucket and returns 503 when
Google Places is not configured. All routes are same-origin in production, JSON, rate-limited per
client IP and CORS-restricted.

```bash
curl -sS "<amplify-url>/v1/health"

curl -sS -X POST "<amplify-url>/v1/address-suggestions" \
  -H 'Content-Type: application/json' \
  --data '{"query":"1 Queen Str"}'

curl -sS -X POST "<amplify-url>/v1/locate" \
  -H 'Content-Type: application/json' \
  --data '{"address":"1 Queen Street, Auckland Central, Auckland 1010"}'

curl -sS -X POST "<amplify-url>/v1/locate" \
  -H 'Content-Type: application/json' \
  --data '{"location":{"lat":-36.843387,"lon":174.766421}}'
```

The suggestion response has this shape (empty `suggestions` when nothing matches):

```json
{
  "requestId": "…",
  "suggestions": [
    {
      "placeId": "…",
      "label": "1 Queen Street, Auckland Central, Auckland 1010, New Zealand",
      "primaryText": "1 Queen Street",
      "secondaryText": "Auckland Central, Auckland 1010, New Zealand"
    }
  ]
}
```

The UI waits for a typing pause, requires three characters, and shows the predictions as an
accessible combobox/listbox with "Powered by Google Maps" attribution. Suggestion queries and
results are not written to application logs or cached; when a suggestion is selected, the normal
`/v1/locate` request still geocodes the address with LINZ.

For a `location` request, `address.input` is `"Current location"`. Zone and repairer matching use
the supplied coordinates exactly, while a nearby LINZ address may populate `address.matched` for
display. Coordinates, like addresses and IP addresses, are not written to application logs. The
browser only sends the coordinates after the user grants permission; the page's
`Permissions-Policy` allows geolocation for its own origin.

When a browser map key is configured, the result map plots the incident location (marker `A`) and
each recommended repairer (markers `1`–`3`, matching the numbered list below) and uses
`fitBounds` so the initial view contains all of them. Marker coordinates come from the API
response; the map is omitted entirely when no browser key is configured.

```json
{
  "requestId": "…",
  "outcome": "MATCHED",
  "address": {
    "input": "1 Queen Street, Auckland Central, Auckland 1010",
    "status": "MATCHED",
    "matched": "1 Queen Street, Auckland Central, Auckland",
    "confidence": 1
  },
  "location": { "lat": -36.843387, "lon": 174.766421 },
  "zone": { "status": "MATCHED", "id": "CEN", "name": "Central Auckland" },
  "repairers": [
    {
      "id": "R005",
      "name": "Queen St Motor Body",
      "location": { "lat": -36.8485, "lon": 174.7633 },
      "distanceKm": 0.63
    }
  ]
}
```

`outcome` is one of `MATCHED`, `OUTSIDE`, `MANUAL_REFERRAL`, `ADDRESS_NOT_FOUND` or
`ADDRESS_AMBIGUOUS`. Domain outcomes return HTTP 200; invalid payloads return 400/413/415, abuse
returns 429, and provider or data failures return 503. Ambiguous responses include
`address.candidates` and never a confirmed location. The suggested response shape was extended with
`outcome` and `address.status` so the front end and curl callers can distinguish every state; see
[DESIGN.md](DESIGN.md).

Useful edge-case inputs: `1 Queen Street, Auckland Central, Auckland 1010` (CEN / matched),
`290 Parnell Road, Parnell, Auckland` (excluded precinct / manual referral), `1 Queen Street, Waihi`
(outside), `1 Queen Street` (ambiguous), `99999 Nowhere Road, Auckland` (not found).

## Deploy to AWS Amplify Gen 3

The repository is configured for **AWS Amplify Gen 3** (the new Amplify, not classic Amplify
Hosting or the Amplify Gen 2 `ampx` workflow). [`amplify.jsonc`](amplify.jsonc) is the deployment
configuration, and the Next.js adapter writes the deployment bundle to `.amplify`. There is no
Amplify backend: no database, sign-in, or backend block is used.

Prerequisites: Node.js 24+, an up-to-date **AWS CLI v2** that includes `aws amplifygen3`
(`aws amplifygen3 help`), AWS credentials (`aws login` or `aws sso login`), and a GitHub or GitLab
repository. Run the commands from the repository root. Gen 3 is available in Sydney
(`ap-southeast-2`); set that as the AWS CLI region (`aws configure set region ap-southeast-2`).

1. Push the repository to GitHub or GitLab. The repo's `origin` is used by `--git .`.
2. Create the Gen 3 app and connect the repository. This does not deploy yet:

   ```bash
   aws amplifygen3 create --name claim-location-service --git .
   ```

   If the app name is already taken, choose another name and update `"name"` in `amplify.jsonc`.
   The command writes or uses `amplify.jsonc`; commit any changes. To make `main` the production
   branch explicitly, run:

   ```bash
   aws amplifygen3 app edit --git-branch main
   ```

3. Set environment variables for the production environment (repeat with `--env preview` if the
   preview environment should have the same integrations). These are build-time inputs for this
   app because `next.config.ts` inlines them:

   ```bash
   aws amplifygen3 var set GOOGLE_MAPS_JS_API_KEY "<browser-map-key>" --env production
   aws amplifygen3 var set GOOGLE_PLACES_API_KEY --secret --env production
   ```

   The map key is browser-visible and is not a secret. The Places key is server-only; the
   `--secret` command prompts for it without putting it in shell history. Commands without
   `--env` target `preview`, so include `--env production` for production.

   The variables are per environment. The app reads them at build time (via `next.config.ts`) and
   inlines them, so a change needs a new deployment. A service-side Gen 3 build receives the
   environment's variables and secrets; if you later build in another CI and use
   `deploy --prebuilt`, secrets are **not** available to that build unless you add them to the CI
   environment too.

   Optional variables:

   | Variable                                    | Purpose                                                                   |
   | ------------------------------------------- | ------------------------------------------------------------------------- |
   | `ZONE_TIE_BREAK`                            | `area` (default), `zone-id` or `document-order`.                          |
   | `ALLOWED_ORIGINS`                           | Extra comma-separated browser origins allowed to call `/v1/*`.            |
   | `RATE_LIMIT_REQUESTS_PER_MINUTE`            | Per-IP locate/page rate; default 30.                                      |
   | `RATE_LIMIT_BURST`                          | Per-IP locate/page burst; default 10.                                     |
   | `SUGGESTION_RATE_LIMIT_REQUESTS_PER_MINUTE` | Per-IP autocomplete rate; default 60.                                     |
   | `SUGGESTION_RATE_LIMIT_BURST`               | Per-IP autocomplete burst; default 20.                                    |
   | `LINZ_ADDRESS_QUERY_URL`                    | Override for a local/mocked geocoder endpoint. Default is LINZ's service. |
   | `LOG_LEVEL`                                 | `debug`, `info` (default), `warn` or `error`.                             |

   The historical `GOOGLE_MAPS_EMBED_API_KEY` name is still read as a fallback, but Gen 3
   deployments should set the new `GOOGLE_MAPS_JS_API_KEY` name.

4. Configure the Google keys:
   - For the optional map, enable **Maps JavaScript API** for the browser key, restrict the key to
     that API, and add HTTP referrers for the Amplify production URL and
     `http://localhost:3000/*`. Billing must be enabled.
   - For optional address suggestions, enable
     **[Places API (New)](https://developers.google.com/maps/documentation/places/web-service/overview)**,
     create a separate server key restricted to that API, and set it as `GOOGLE_PLACES_API_KEY`
     with Application restrictions set to None and an API quota. This key is used by the server,
     is not sent to the browser, and must not reuse the browser map key or be referrer-restricted.
     The UI shows Google Maps attribution beside its suggestion list. The locate step still
     geocodes with LINZ; Google is not used for the final location match. Google's Places policies
     also require publicly accessible Terms of Use and Privacy Policy pages incorporating its
     terms and privacy policy; add those before production use.

5. Deploy. With the Git repository connected, a push to `main` deploys `production` and other
   branches deploy `preview`; alternatively run:

   ```bash
   aws amplifygen3 deploy --env production
   ```

   Gen 3 installs with pnpm, runs `npx @aws-amplifygen3/adapter-nextjs` on Node.js 24, and deploys
   the `.amplify` output. The production URL is in the form
   `https://<app-name>.amplify.app` (Gen 3 may add a suffix if the name is taken). The previous
   Hosting URL format and `amplify.yml` are no longer used.

6. Choose an Amplify plan. Basic is free but includes only 5 vCPU-hours of compute per month;
   the 90,000-lookup assumption in `DESIGN.md` needs Pro. Upgrade in the Amplify console before
   real traffic if needed; enable overage only on Pro/Pro Plus if the workload may exceed the
   included compute.

7. If an old classic Amplify Hosting app or custom domain exists, keep it running while you
   verify the Gen 3 deployment, then follow the official
   [Hosting-to-Gen 3 migration guide](https://docs.aws.amazon.com/amplify/latest/userguide/migrate-app.html)
   to transfer traffic. The two products are separate apps.

Before submitting, check the deployed health endpoint and run the example address, then add the live
URL and screenshots to the submission form.

**Amplify Gen 3 plan cost:** plans are flat monthly prices with shared allowances. Basic is $0 with
5 vCPU-hours, 400 GB-hours, 1M CDN requests and 100 GB transfer; Pro is $20 with 100 vCPU-hours,
1,000 GB-hours, 1M CDN requests and 1 TB transfer; Pro Plus is $45 with 150 vCPU-hours,
1,500 GB-hours, 10M CDN requests and 50 TB transfer. Builds count toward compute and memory.
At the 90,000-lookup assumption, the estimated 26.25 vCPU-hours (1 s locate plus 0.05 s page at one
vCPU) exceed Basic, so Pro ($20) is needed; at 10x, Pro Plus plus compute overage is about $58.50.
The backend allowance is unused because this app has no database. See [DESIGN.md](DESIGN.md) for
the assumptions. The original `$5` ceiling is already exceeded by the Pro plan before any optional
Google feature is enabled.

**Google Places autocomplete cost:** this feature is opt-in. Google's Places API (New) currently
allows 10,000 free Autocomplete requests per month and then about $2.83 per 1,000 at the first paid
tier. At 3,000 lookups/day, even one request per lookup is 90,000 requests/month—roughly
$226/month after the free allowance. The client debounce, three-character minimum and separate
per-IP rate limit reduce calls but do not remove that cost. Leave `GOOGLE_PLACES_API_KEY` unset if
it is not needed; otherwise set a Google Cloud quota and billing alert. See [DESIGN.md](DESIGN.md)
for the full cost note.

**Result map cost:** the marker map uses Google Maps JavaScript API Dynamic Maps, not the old free
Embed API. Dynamic Maps currently has a 10,000-load monthly free cap and then about $7 per 1,000 at
the first paid tier. At 90,000 result renders that is roughly **$560/month**; at 10x it is about
**$4,550/month**. Leave the browser map key unset if the map is not needed or the cost is not
acceptable. The map also sends the incident and repairer locations to Google when it loads; that
third-party processing needs a privacy review before production.

### If address suggestions return 503

The server log event is `address_suggestions_failed`; its `upstreamStatus` and `upstreamCode`
fields are Google's response, not the entered address. A Google `403` / `PERMISSION_DENIED` means
the request reached Google but the key was not authorized. Check, in the key's Google Cloud
project:

- **Places API (New)** is enabled (not just the legacy Places API);
- the API key's API restrictions include **Places API (New)**;
- the server key has no HTTP-referrer or IP restriction, and is not the browser map key;
- billing is enabled.

You can test the key independently of the app:

```bash
curl -sS -X POST "https://places.googleapis.com/v1/places:autocomplete" \
  -H "Content-Type: application/json" \
  -H "X-Goog-Api-Key: $GOOGLE_PLACES_API_KEY" \
  --data '{"input":"1 Queen Str","includedRegionCodes":["nz"]}'
```

Expect HTTP 200 with `suggestions`. Google key/permission changes need a rebuild/redeploy because
the app reads this value at build time.

### If the result map does not load

Check the browser console for a `RefererNotAllowedMapError` or an error saying Maps JavaScript API
is not activated. The browser map key must:

- have **Maps JavaScript API** enabled and included in its API restrictions;
- have billing enabled;
- have an HTTP referrer for the site origin you are testing (for example
  `http://localhost:3000/*` locally and the Amplify domain in production);
- be separate from `GOOGLE_PLACES_API_KEY`.

When the browser key is absent, the UI intentionally renders no map. When the key is present but
not authorized, the map area shows a safe unavailable message rather than exposing key details to
the page.

### Controls that are now manual

Amplify Gen 3 includes a CDN, managed SSR compute, build infrastructure, DDoS protection and a
managed firewall under the plan, but it does not create the removed CDK resources as code:

- There is no API Gateway stage throttle. The app's per-IP token bucket applies to page documents
  and API calls, but it is per SSR process. Basic has no custom web ACLs; Pro and Pro Plus can add
  web ACLs and rate-limiting rules in the console.
- CloudWatch alarms, SNS notification topics and a Budget are not created by this repository. The
  old `$5` Budget cannot represent this stack once Pro or Google map/Places features are enabled;
  create any plan-aligned budget or alarm in the AWS console if required. CloudWatch metrics exist
  in the `AWS/AmplifyGen3` namespace.
- Gen 3 sends logs to CloudWatch Logs, which bill separately. Production access-log sampling,
  retention and alarms are console/CLI settings, not set here.
- Builds and SSR share the plan's compute and memory allowances. Builds have a one-hour limit and
  always run on Node.js 24; there is no custom build image.
- The app's security headers and CSP remain in `next.config.ts` and `proxy.ts`, which the Next.js
  adapter applies. Gen 3's `routes` setting is not used for these headers.

[DESIGN.md](DESIGN.md) records the cost model and the consequences of these trade-offs.

## Cleanup

Delete the Gen 3 app with:

```bash
aws amplifygen3 app delete --app claim-location-service --yes
```

This removes the app and both environments. Separately delete any budget, CloudWatch alarm, WAF
resource or log group you created manually. If an old classic Amplify Hosting app still exists,
delete it separately. There is no CDK bootstrap stack, database, VPC, NAT or container service to
clean up.

## Data and decisions

The supplied files are copied unchanged to [`data/`](data/); the runtime parser performs bounded
cleaning (status whitespace/case, swapped or sign-flipped coordinates, unclosed rings, HTML in
names, duplicate IDs, missing coordinates and unknown zone references). The web runtime imports the
generated bundle rather than reading `data/` at request time; tests assert the bundle is
byte-for-byte in sync with the source files. The full findings and treatment are in
[DATA_QUALITY.md](DATA_QUALITY.md) and summarised in [DESIGN.md](DESIGN.md). Current handling
decisions include:

- Zone selection uses active zones whose validity period includes today in Pacific/Auckland time.
- Boundary points are inside; a point strictly inside a hole is excluded, and if it is in no other
  eligible zone the result is `MANUAL_REFERRAL`.
- Overlapping zones use the lowest priority number. Equal priority uses the smallest polygon area,
  then zone id; `ZONE_TIE_BREAK=area|zone-id|document-order` changes the rule.
- Only ACTIVE repairers with coordinates and the winning zone are recommended; up to three by
  great-circle distance, distance ties by higher weekly capacity.
- Exact normalised address matches are confirmed. Partial matches return candidates; they are
  never silently treated as a confirmed location.

Full design rationale, cost model, threat model and production recommendations:
[DESIGN.md](DESIGN.md). AI tool use is recorded in [AI_USAGE.md](AI_USAGE.md).

## Repository notes

- The supplied candidate brief and raw data-pack originals are intentionally not tracked by Git;
  only the unchanged application copies in `data/` are committed. Keep the repository private.
- No secrets are committed. `.env` is a tracked, non-secret defaults file; `.env.local` is ignored
  for local keys and `.env.example` lists the names. Do not put Google keys in `.env`; set them in
  `.env.local` locally and in the Gen 3 environment in AWS.
- Node.js 24 is required locally and by Gen 3. Package management is pnpm 11.29.0 (pinned in
  `packageManager`); `pnpm-lock.yaml` is committed and CI/Gen 3 install with `--frozen-lockfile`.
  `pnpm-workspace.yaml` sets `nodeLinker: hoisted` because the Gen 3 middleware compute cannot
  package pnpm's symlinked store.
- Deployment is `amplify.jsonc` with the `@aws-amplifygen3/adapter-nextjs` command; `.amplify/` is
  build output and ignored by Git.
- The LINZ address data is CC BY 4.0; the UI links to its source.
- **Time spent:** TODO — replace with the actual focused time before submission (the brief asks for
  this).

## Submission checklist

- [ ] Push the repository to GitHub/GitLab, install/update the AWS CLI v2 (with `amplifygen3`),
      and create the Gen 3 app in Sydney with:
      `aws amplifygen3 create --name claim-location-service --git .`.
- [ ] Build with `npx --yes @aws-amplifygen3/adapter-nextjs` (Node.js 24) before deploying.
- [ ] Set the environment variables in each Gen 3 environment before the first build; use a
      service-side build so the Places secret is available to the build, or add that build secret
      to your CI if you deploy prebuilt output.
- [ ] Deploy and replace the live-URL placeholder in the submission form.
- [ ] Restrict the browser Maps JavaScript key by API and HTTP referrer if the result map is
      enabled, and confirm it is separate from the server Places key.
- [ ] If autocomplete is enabled, restrict the separate Places API (New) key, set a Google Cloud
      quota/billing alert, and verify the "Powered by Google Maps" attribution; otherwise leave
      `GOOGLE_PLACES_API_KEY` unset.
- [ ] Choose/upgrade the Gen 3 plan for the expected compute; the 90k-load assumption needs Pro.
      If a `$5` alert is still required, record that the plan plus optional Google features
      exceeds it; create any plan-aligned Budget or CloudWatch alarm manually.
- [ ] Fill in the time spent in this README and in `AI_USAGE.md`, and review the five prompts listed
      there.
- [ ] Invite the reviewer if the repository is private.
- [ ] Delete the Gen 3 app (`aws amplifygen3 app delete --app claim-location-service --yes`), any
      legacy Hosting app, and manually created Budget/WAF/log resources after the interview.
