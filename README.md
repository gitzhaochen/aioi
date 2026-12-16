# Claim location and repairer matching

A small full-stack service for a New Zealand motor insurer. Given an incident street address (or
the browser's current location), it can offer Google Places address suggestions while typing, then
geocode the chosen address with the authoritative LINZ NZ Addresses dataset, select the repair
service zone and return up to three approved repairers nearest the incident.

This is a deliberately small submission: one Next.js 16 application (UI and API) deployed to
**AWS Amplify Hosting** as a Git-connected managed Next.js SSR app, with no database. The earlier
custom Lambda / API Gateway / CDK deployment was removed when the deployment choice changed to
Amplify; those files are no longer in this tree.

**Why this stack:** Amplify Hosting provides HTTPS, a CDN and managed Next.js SSR compute without
maintaining a serverless bridge or an infrastructure stack. Next.js keeps the UI, API and domain
tests in one TypeScript codebase with a fast local loop. LINZ is free and authoritative; using
Google for geocoding would cost about $400/month at this load. The optional Google Places
autocomplete is separately priced and is disabled unless its server key is configured; that cost
is discussed below and in [DESIGN.md](DESIGN.md). The important trade-offs—Sydney
hosting instead of the New Zealand region, no API Gateway-style global throttle, and no
code-managed alarms or AWS Budget—are explained in [DESIGN.md](DESIGN.md).

## Quick start

Prerequisites: Node.js 22+ and pnpm 11 (the repo pins `pnpm@11.29.0` via `packageManager`; run
`corepack enable` once if pnpm is not already on your PATH). Deploying also needs an AWS account and
a GitHub or GitLab repository connected to Amplify Hosting.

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

The `dev` and `build` scripts run `pnpm data:generate` automatically. It recreates
[`src/generated/reference-data.ts`](src/generated/reference-data.ts) from the unchanged files in
[`data/`](data/), so the SSR runtime never depends on a writable project directory. The first
request to a LINZ address takes about 0.5–2 seconds; a warm server process caches positive results
for its lifetime. Local development needs internet access to LINZ (and to Google if suggestions are
enabled).

```bash
pnpm test                        # 85 unit/API/data tests, no AWS or network calls
pnpm lint
pnpm typecheck
pnpm format:check
pnpm build                       # Next.js production build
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
  "repairers": [{ "id": "R005", "name": "Queen St Motor Body", "distanceKm": 0.63 }]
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

## Deploy to AWS Amplify Hosting

The app is configured for the established, Git-connected **Amplify Hosting** product. The repository
supplies the Next.js build spec in [`amplify.yml`](amplify.yml); the Amplify app and branch are
created in the AWS console. (This is the `amplify.yml` Hosting path, not a custom CDK deployment or
the new Amplify Gen 3 product.)

1. Push this repository to GitHub or GitLab. Amplify Hosting deploys from a remote Git repository,
   not from the local filesystem.
2. In the AWS console choose **AWS Amplify Hosting**, select **Asia Pacific (Sydney),
   `ap-southeast-2`**, and create an app connected to the repository and branch you want to deploy.
   Amplify Hosting is not available in `ap-southeast-6`; Sydney is the nearest supported region, so
   request data is processed in Australia rather than New Zealand. Amplify detects Next.js SSR and
   uses the checked-in build spec.
3. Add environment variables for the branch (all optional). They are read at build time by
   `next.config.ts` and inlined, so a change needs a new deployment. The Maps Embed key is
   browser-visible; the Places key is used only by the server route:

   | Variable                                    | Purpose                                                                   |
   | ------------------------------------------- | ------------------------------------------------------------------------- |
   | `GOOGLE_MAPS_EMBED_API_KEY`                 | Optional Google Maps Embed map; the key is browser-visible by design.     |
   | `GOOGLE_PLACES_API_KEY`                     | Optional server-only Places API (New) key for address suggestions.        |
   | `ZONE_TIE_BREAK`                            | `area` (default), `zone-id` or `document-order`.                          |
   | `ALLOWED_ORIGINS`                           | Extra comma-separated browser origins allowed to call `/v1/*`.            |
   | `RATE_LIMIT_REQUESTS_PER_MINUTE`            | Per-IP locate/page rate; default 30.                                      |
   | `RATE_LIMIT_BURST`                          | Per-IP locate/page burst; default 10.                                     |
   | `SUGGESTION_RATE_LIMIT_REQUESTS_PER_MINUTE` | Per-IP autocomplete rate; default 60.                                     |
   | `SUGGESTION_RATE_LIMIT_BURST`               | Per-IP autocomplete burst; default 20.                                    |
   | `LINZ_ADDRESS_QUERY_URL`                    | Override for a local/mocked geocoder endpoint. Default is LINZ's service. |
   | `LOG_LEVEL`                                 | `debug`, `info` (default), `warn` or `error`.                             |

4. Deploy. The build runs `pnpm install --frozen-lockfile`, then `pnpm build`; the build script
   regenerates the bundled data. Amplify serves the Next.js output from `.next` and gives the branch an
   `https://<branch>.<app-id>.amplifyapp.com` URL. Pushes to the connected branch rebuild
   automatically.
5. For the optional map, restrict the Google Maps Embed key in Google Cloud Console to the **Maps
   Embed API** and to HTTP referrers `https://<your-amplify-domain>/*` (plus
   `http://localhost:3000/*` for local work).
6. For optional address suggestions, enable
   **[Places API (New)](https://developers.google.com/maps/documentation/places/web-service/overview)**,
   create a separate API key
   restricted to that API, and set it as `GOOGLE_PLACES_API_KEY`. This key is used by the server;
   it is not sent to the browser and must not use the Maps Embed key or an HTTP-referrer
   restriction (leave Application restrictions as None, and set an API quota). The UI shows Google
   Maps attribution beside its custom suggestion list. The locate
   step still geocodes with LINZ; Google is not used for the final location match. Google's Places
   policies also require publicly accessible Terms of Use and Privacy Policy pages incorporating
   its terms and privacy policy; add those before production use.

Before submitting, check the deployed health endpoint and run the example address, then add the live
URL and screenshots to the submission form.

**Google Places autocomplete cost:** this feature is opt-in. Google's Places API (New) currently
allows 10,000 free Autocomplete requests per month and then about $2.83 per 1,000 at the first paid
tier. At 3,000 lookups/day, even one request per lookup is 90,000 requests/month—roughly
$226/month after the free allowance. The client debounce, three-character minimum and separate
per-IP rate limit reduce calls but cannot bring this under the original `$5` ceiling. Leave
`GOOGLE_PLACES_API_KEY` unset if that ceiling is mandatory; otherwise set a Google Cloud quota and
billing alert. See [DESIGN.md](DESIGN.md) for the full cost note.

### If address suggestions return 503

The server log event is `address_suggestions_failed`; its `upstreamStatus` and `upstreamCode`
fields are Google's response, not the entered address. A Google `403` / `PERMISSION_DENIED` means
the request reached Google but the key was not authorized. Check, in the key's Google Cloud
project:

- **Places API (New)** is enabled (not just the legacy Places API);
- the API key's API restrictions include **Places API (New)**;
- the server key has no HTTP-referrer or IP restriction, and is not the browser Maps Embed key;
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

### Controls that are now manual

Amplify Hosting does not replace the removed CDK resources with code-managed equivalents:

- There is no API Gateway stage throttle. The app's per-IP token bucket applies to page documents
  and API calls, but it is per SSR process; distributed or static-asset abuse needs AWS WAF.
- The previous CloudWatch alarms, SNS email topic and `$5` AWS Budget were part of the removed
  stack. The repo does not create them. If they remain submission requirements, create the Budget
  in AWS Billing and the alarm in CloudWatch/Amplify monitoring manually, or restore separate
  infrastructure-as-code. The optional Amplify WAF add-on was quoted at about $15/month and is not
  enabled.
- Log retention is a console setting for the Amplify-managed SSR logs; it is not set by this repo.

[DESIGN.md](DESIGN.md) records the cost model and the consequences of these trade-offs.

## Cleanup

Delete the app in the AWS Amplify Hosting console (this removes the branch, managed SSR compute and
CDN configuration), and separately delete any budget, WAF or log group you created manually. There
is no CDK bootstrap stack to clean up. Nothing in the application uses a database, VPC, NAT or
container service.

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
- No secrets are committed; `.env.local` is ignored and `.env.example` contains names only.
- Package management is pnpm 11.29.0 (pinned in `packageManager`); `pnpm-lock.yaml` is committed and
  CI/Amplify install with `--frozen-lockfile`.
- The LINZ address data is CC BY 4.0; the UI links to its source.
- **Time spent:** TODO — replace with the actual focused time before submission (the brief asks for
  this).

## Submission checklist

- [ ] Push the repository to GitHub/GitLab and connect it to AWS Amplify Hosting in Sydney.
- [ ] Set the optional environment variables, deploy, and replace the live-URL placeholder in the
      submission form.
- [ ] Restrict the Google Maps Embed key by API and HTTP referrer if the map is enabled.
- [ ] If autocomplete is enabled, restrict the separate Places API (New) key, set a Google Cloud
      quota/billing alert, and verify the "Powered by Google Maps" attribution; otherwise leave
      `GOOGLE_PLACES_API_KEY` unset.
- [ ] If they are still required, create the `$5` AWS Budget and a CloudWatch/Amplify alarm
      manually, and capture the evidence; these are no longer created by this repository.
- [ ] Fill in the time spent in this README and in `AI_USAGE.md`, and review the five prompts listed
      there.
- [ ] Invite the reviewer if the repository is private.
- [ ] Delete the Amplify app and any manually created Budget/WAF/log resources after the interview.
