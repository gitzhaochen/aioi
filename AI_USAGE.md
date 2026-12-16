# AI usage

> Draft to finish before submission: replace the remaining `TODO` (actual time spent), add any
> further prompts you want to include (five are listed), and review every statement below as your
> own.

## 1. Tools and models

- **DeepSeek Harness / deepseek-flash** — this agent session: requirements analysis, design
  options, implementation, tests, deployment configuration (initially a custom CDK/Lambda stack,
  later AWS Amplify Hosting, now AWS Amplify Gen 3), review prompts and documentation. No model was
  given AWS credentials, Google Cloud credentials, or access to the production account.
- **Candidate:** add any other AI tools/models you used during review, deployment or the interview
  preparation, and what you used each for.

## 2. Prompts that mattered

1. The initial request (excerpt):

   > 这个是项目需求文档，… 我计划使用nextjs(前后端)+google map 服务，需要部署到aws上，项目最终包含精简的
   > README.md、DESIGN.md 和 AI_USAGE.md，请帮分步骤实施吧

2. The deployment review (excerpts of two further prompts from the same session):

   > 当前的aws部署方案是啥

   > 部署方案 换成 AWS Amplify，删除涉及的相关文件

3. The package-manager switch (excerpt):

   > 换成pnpm方案

4. The address-autocomplete request (excerpt):

   > 用户输入地址 使用google map Place Autocomplete 服务 做到 自动补全地址 并提供枚举地址 让用户选择

## 3. Where AI output needed correction

1. **Google geocoding was far too expensive.** The initial stack choice named Google Maps; using
   Google for the geocoder at 90,000 lookups/month, after 10,000 free monthly events, would cost
   about **$400/month** at $5/1,000. The cost check happened before the geocoder was built, so we
   switched to LINZ NZ Addresses for geocoding and kept the optional Google map (originally the free
   Embed API; later moved to Maps JavaScript for the multi-marker fit, item 7). This decision is
   recorded in DESIGN.md.
2. **A partial address returned a wrong-city candidate.** During live testing,
   `10 Ponsonby Road, Ponsonby, Auckland 1011` produced a Karori, Wellington suggestion because
   the fallback prefix query had returned it. The code now requires every supplied suburb/city
   token to appear in a candidate and returns `ADDRESS_NOT_FOUND` otherwise. I added this to the
   regression tests.
3. **The first CSP allowed unsafe inline scripts.** That made the HTML output less meaningful as
   XSS defence. I moved CSP generation into a per-request proxy with a nonce, verified hydration in
   a real browser, and kept `unsafe-eval` only for the development environment where React needs it.
4. **The first deployment was too much custom infrastructure for the chosen approach.** The AI first
   built a custom Lambda + API Gateway + CDK stack. After reviewing the deployment choice I asked for
   the Git-connected AWS Amplify Hosting path instead, and we removed the custom files, added
   `amplify.yml`, and switched to build-time data bundling and build-time configuration. Amplify Hosting's console environment
   variables are not exposed to Next.js server components by default, so I verified that a build
   created with the variables set still produced the map iframe after the server was started
   without them. The trade-offs (Sydney region, no API Gateway global throttle, manual alarms and
   Budget) are recorded in DESIGN.md; the earlier stack remains in Git history for comparison.
5. **Google Place Autocomplete conflicts with the original `$5` ceiling.** The requested feature
   calls a paid Google API. At 90,000 lookups/month and three suggestions per lookup, Google's
   10,000 free calls plus tiered pricing is about **$641/month**; even one call per lookup is about
   $226/month. I kept the feature opt-in behind `GOOGLE_PLACES_API_KEY` with a code fallback to
   manual entry, and recorded the cost rather than presenting it as within the original ceiling. I
   will decide before production whether to raise the budget, use a LINZ-backed suggestion source,
   or disable it.
6. **The first Places failure log was not actionable.** When the configured Google key was
   rejected, the server logged only `SUGGESTIONS_UNAVAILABLE`; I reproduced the request directly
   against `places.googleapis.com` and found a Google `403 PERMISSION_DENIED`, then added safe
   `upstreamStatus`/`upstreamCode` logging and README troubleshooting without logging the query or
   key. The app request shape is correct; the key's Google Cloud API enablement/restrictions need
   to be corrected.
7. **The multi-marker map could not stay on the free Embed API.** The Embed API supports only one
   place per iframe, so showing the incident plus up to three repairers with automatic fit required
   the browser Maps JavaScript API, a new/renamed browser key configuration, CSP exceptions
   (`unsafe-eval`, inline styles, Google origins) and paid Dynamic Maps loads. I kept the map
   opt-in, added a safe error state, and documented the new API/billing/privacy requirements rather
   than hiding them behind the old Embed setup.
8. **Amplify Hosting was replaced by Amplify Gen 3.** The 2026 Gen 3 product uses Node.js 24,
   `amplify.jsonc`, the `@aws-amplifygen3/adapter-nextjs` build command and the `aws amplifygen3`
   CLI. I removed `amplify.yml`, added the Gen 3 configuration, updated CI and changed the plan
   cost model. The Gen 3 middleware compute initially rejected pnpm's symlinked `@swc/helpers`;
   setting `nodeLinker: hoisted` in `pnpm-workspace.yaml` fixed the adapter build. I could not
   create the cloud app or deploy because this environment has no AWS CLI v2 or AWS credentials.

## 4. What I deliberately did not delegate

- AWS account access, installing the AWS CLI, creating the Gen 3 app and connecting Git,
  per-environment variables/secrets, plan selection, any manual Budget/alarms/log-retention setup,
  and teardown were kept with me; no credentials were shared with the AI tool.
- I chose pnpm 11 as the package manager and reviewed the resulting lockfile, CI and Amplify build
  command changes myself.
- I requested the optional Google Places autocomplete and will own its Google Cloud key, quotas,
  cost and terms review; the implementation keeps the key server-side and falls back to manual
  address entry when suggestions are unavailable.
- The final choice to accept a public LINZ endpoint (no SLA, third-party processing), the privacy
  assessment for sending addresses to LINZ/Google and processing requests in Sydney, and the
  residual distributed-abuse and cost risk are business/risk calls I will review and own before
  submission; I do not treat the model's recommendation as a substitute for that review.
- I will read and verify the submitted code and the live deployment myself before the interview;
  every line needs to be explainable.

## 5. Time spent

**TODO (candidate): record the actual focused time spent (the brief asks for this, and asks that it
be honest).**
