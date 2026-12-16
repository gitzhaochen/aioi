# AI usage

## Tools and models

- **DeepSeek Harness / deepseek-flash** for this agent session: requirements analysis, design
  options, implementation, tests, documentation and deployment configuration. No model was given
  AWS credentials, Google Cloud credentials or access to the production account.
- **Other tools/models:** none recorded for this implementation.

## Prompts that mattered

Translated excerpts from the original Chinese prompts:

1. The initial request:

   > This is the project requirements document... I plan to use Next.js (front end and back end) +
   > Google Maps services and deploy to AWS. The final project should include concise README.md,
   > DESIGN.md and AI_USAGE.md. Please help implement it step by step.

2. Deployment review:

   > What is the current AWS deployment plan?

   > Switch the deployment plan to AWS Amplify and remove the related files.

3. Package manager:

   > Switch to pnpm.

4. Address autocomplete:

   > When the user enters an address, use the Google Maps Place Autocomplete service to complete the
   > address and provide a list of addresses to choose from.

5. Front-end design revision:

   > These are the new design files. Update the front end to match this design.

   > For Google Maps, you can refer to the previous implementation rather than this design mock.

## Where AI output needed correction

1. **Google geocoding was too expensive.** At 90,000 monthly lookups, Google would cost about
   $400/month. The final geocode was moved to LINZ; Google remains optional for suggestions and the
   map.
2. **A partial address returned a wrong-city candidate.** Testing exposed that a prefix fallback
   could surface Karori for a Ponsonby address. The matcher now requires every supplied suburb/city
   token to appear in the candidate, otherwise it returns `ADDRESS_NOT_FOUND`; this is covered by
   the regression tests.
3. **The first CSP allowed unsafe inline scripts.** CSP generation moved into a per-request proxy
   with a nonce, verified in a real browser; `unsafe-eval` is limited to development.
4. **Deployment was simplified repeatedly.** The first draft used a custom Lambda + API Gateway +
   CDK stack; it was replaced by Git-connected Amplify Hosting, then by AWS Amplify Gen 3 using
   Node.js 24, `amplify.jsonc` and the Next.js adapter. The Gen 3 middleware build also required
   `nodeLinker: hoisted` for pnpm. The agent environment had no AWS credentials, so the candidate
   handled login, app creation and deployment.
5. **Google features conflict with the original $5 ceiling.** Places costs about $226/month at one
   call per lookup and about $641/month at three; the multi-marker map required paid Dynamic Maps
   loads instead of the free Embed API. Both remain opt-in with separate keys, safe failure states,
   CSP exceptions and limited logging of upstream status codes. The costs and privacy implications
   are documented rather than hidden.
6. **A Google Places `Auckland CBD` label did not resolve through LINZ.** LINZ calls the locality
   `Auckland Central`, so the label selected from autocomplete returned `ADDRESS_NOT_FOUND`. The
   address normaliser now maps the `CBD` locality alias to `Central`; regression tests cover the
   label and the resulting LINZ query.

## What I kept

- AWS account access, CLI login, app creation, environment variables/secrets, plan selection,
  manually created Budget/alarms/log-retention settings, and teardown.
- Google Cloud keys, quotas, cost/terms review and the decision to keep the Google features opt-in.
- The business decisions around the public LINZ endpoint, sending data to third parties, Sydney
  processing and residual distributed-abuse/cost risk.
- Final code and live-deployment verification before the interview.

## Time spent

Approximately 4 hours.
