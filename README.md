# Claim location and repairer matching

A small full-stack service for a New Zealand motor insurer. Given an incident street address, it
geocodes it with the authoritative LINZ NZ Addresses dataset, selects the repair service zone and
returns up to three approved repairers nearest the incident.

This is a deliberately small submission: one Next.js 16 application (UI and API) on one AWS Lambda
behind an API Gateway HTTP API, with TypeScript CDK for all infrastructure and no database.

**Why this stack:** serverless has no idle cost at 3,000 lookups/day, and API Gateway supplies HTTPS,
scoped invocation and a built-in throttle. Next.js keeps the UI, API and domain tests in one
TypeScript codebase with a fast local loop. LINZ is free and authoritative; using Google for
geocoding would cost about $400/month at this load. CDK makes the whole stack reproducible and
removable. The reasoning and the 10x cost trade-off are in [DESIGN.md](DESIGN.md).

## Quick start

Prerequisites: Node.js 22+, npm, and AWS credentials with permission to deploy (CDK bootstrap,
CloudFormation, IAM, Lambda, API Gateway, CloudWatch, SNS, Budgets and SSM).

```bash
cp .env.example .env.local       # set ALARM_EMAIL; optional Google Maps Embed key
npm install
npm run dev                      # http://localhost:3000
```

The first request to a LINZ address takes about 0.5–2 seconds; a warm Lambda/Node process caches
positive results for the life of that process. Local development needs internet access to LINZ.

```bash
npm test                         # 72 unit/API/bridge tests, no AWS or network calls
npm run lint
npm run typecheck
npm run format:check
npm run build                    # Next.js production build
npm run build:lambda             # build + package the Lambda asset
npm run verify:lambda            # invoke the packaged handler with synthetic HTTP API events
npm run data:report -- --write   # regenerate DATA_QUALITY.md
```

`npm run verify:lambda` calls the live LINZ endpoint for one locate request, so it needs internet
access. It does not need AWS.

## API

Both endpoints are HTTPS-only, JSON, rate-limited and CORS-restricted. `GET /v1/health` reports
dataset counts, data-quality issue counts and checksums. `POST /v1/locate` accepts:

```bash
curl -sS "<api-url>/v1/health"

curl -sS -X POST "<api-url>/v1/locate" \
  -H 'Content-Type: application/json' \
  --data '{"address":"1 Queen Street, Auckland Central, Auckland 1010"}'
```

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
`address.candidates` and never a confirmed location. The suggested response shape was extended
with `outcome` and `address.status` so the front end and curl callers can distinguish every state;
see [DESIGN.md](DESIGN.md).

Useful edge-case inputs: `1 Queen Street, Auckland Central, Auckland 1010` (CEN / matched),
`290 Parnell Road, Parnell, Auckland` (excluded precinct / manual referral), `1 Queen Street, Waihi`
(outside), `1 Queen Street` (ambiguous), `99999 Nowhere Road, Auckland` (not found).

## Deploy to AWS

Infrastructure is TypeScript CDK in [`infra/`](infra/) and is pinned to
**Asia Pacific (New Zealand), `ap-southeast-6`**. The stack contains one ARM64 Node.js 22 Lambda,
one HTTP API with a 30 rps / 50 burst stage throttle, three CloudWatch alarms, one SNS email topic,
one `$5` monthly AWS Budget and a 14-day log group. The runtime IAM role can only write its own
log stream; it has no S3, database or secret permissions.

```bash
# .env.local must contain ALARM_EMAIL (required) and, optionally, the Google Maps key.
npm run bootstrap                # once per AWS account/region
npm run deploy                   # builds Next.js, packages Lambda, deploys CDK
```

`npm run bootstrap` creates the CDK bootstrap stack. `npm run deploy` prints `ApiUrl`, `ApiHostname`,
`HealthUrl`, `LocateUrl` and `AlarmTopicArn`. Confirm the SNS subscription email and keep
`.env.local` until you tear down.

The optional Google Maps Embed map is enabled by setting `GOOGLE_MAPS_EMBED_API_KEY` in
`.env.local` before deployment. In Google Cloud, restrict that browser key to **Maps Embed API** and
to HTTP referrers:

- `https://<ApiHostname>/*` for the deployed site;
- `http://localhost:3000/*` if you want the map locally.

The key is delivered to the browser by design; the restrictions above are what make its exposure
acceptable. Geocoding never uses Google (see the cost analysis in DESIGN.md).

After deployment:

1. Open `ApiUrl` and run the example address.
2. Save screenshots of the deployed UI and the AWS Budgets page as evidence (the Budget alerts at
   50%, 80% and 100% of $5 actual spend, and 100% forecasted).
3. Optionally rerun `npm run verify:lambda`; the packaged handler passes it locally with synthetic
   API Gateway events.

## Destroy

```bash
npm run destroy                  # removes ClaimLocationStack, including the API, Lambda, alarms,
                                 # SNS topic, budget and log group
```

The CDK bootstrap stack and its small S3 asset bucket remain; remove `CDKToolkit` separately if you
want a completely empty account. Nothing in this stack uses a database, VPC, NAT, ECS or other
idle-priced resource.

## Data and decisions

The supplied files are copied unchanged to [`data/`](data/); the runtime parser performs bounded
cleaning (status whitespace/case, swapped or sign-flipped coordinates, unclosed rings, HTML in
names, duplicate IDs, missing coordinates and unknown zone references). The full findings and how
each was handled are in [DATA_QUALITY.md](DATA_QUALITY.md) and summarised in
[DESIGN.md](DESIGN.md). Current handling decisions include:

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
- The LINZ address data is CC BY 4.0; the UI links to its source.
- **Time spent:** TODO — replace with the actual focused time before submission (the brief asks for
  this).

## Submission checklist

- [ ] Deploy and replace the placeholder live URLs in the submission form (the stack outputs
      `ApiUrl` and `LocateUrl`).
- [ ] Confirm the SNS email subscription and capture the AWS Budgets evidence.
- [ ] Fill in the time spent above and the two remaining `AI_USAGE.md` TODOs.
- [ ] Invite the reviewer if the repository is private.
- [ ] Run `npm run destroy` after the interview and keep the account clean.
