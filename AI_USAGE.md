# AI usage

> Draft to finish before submission: replace the two `TODO` blocks with real prompt excerpts and
> the actual time spent, and review every statement below as your own.

## 1. Tools and models

- **DeepSeek Harness / deepseek-flash** — this agent session: requirements analysis, design
  options, implementation, tests, infrastructure, review prompts and documentation. No model was
  given AWS credentials, Google Cloud credentials, or access to the production account.
- **Candidate:** add any other AI tools/models you used during review, deployment or the interview
  preparation, and what you used each for.

## 2. Prompts that mattered

1. The initial request (excerpt):

   > 这个是项目需求文档，… 我计划使用nextjs(前后端)+google map 服务，需要部署到aws上，项目最终包含精简的
   > README.md、DESIGN.md 和 AI_USAGE.md，请帮分步骤实施吧

2. **TODO (candidate): paste 2–4 further prompts you actually wrote during review/deployment.**
   Good candidates are the prompt where you challenged the Google Maps cost, the one where you
   asked for the abuse/security review, and the one where you asked for deployment verification.
   Replace this placeholder before submitting.

## 3. Where AI output needed correction

1. **Google geocoding was far too expensive.** The initial stack choice named Google Maps; using
   Google for the geocoder at 90,000 lookups/month, after 10,000 free monthly events, would cost
   about **$400/month** at $5/1,000. The cost check happened before the geocoder was built, so we
   switched to LINZ NZ Addresses for geocoding and kept the free Google Maps Embed API for the
   optional map. This decision is recorded in DESIGN.md.
2. **A partial address returned a wrong-city candidate.** During live testing,
   `10 Ponsonby Road, Ponsonby, Auckland 1011` produced a Karori, Wellington suggestion because
   the fallback prefix query had returned it. The code now requires every supplied suburb/city
   token to appear in a candidate and returns `ADDRESS_NOT_FOUND` otherwise. I added this to the
   regression tests.
3. **Docker/Lambda Web Adapter was over-engineering for this environment.** The initial packaging
   thought was a Docker image or a managed Lambda Web Adapter layer. There was no local Docker, and
   the adapter layer is region-specific. I replaced it with a small, locally testable
   `serverless-http` bridge and a synthetic API Gateway event verification script.
4. **The first CSP allowed unsafe inline scripts.** That made the HTML output less meaningful as
   XSS defence. I moved CSP generation into a per-request proxy with a nonce, verified hydration in
   a real browser, and kept `unsafe-eval` only for the development environment where React needs it.

## 4. What I deliberately did not delegate

- AWS account access, deployment, SNS email confirmation, Budgets evidence capture and teardown
  were kept with me; no credentials were shared with the AI tool.
- The final choice to accept a public LINZ endpoint (no SLA, third-party processing), the privacy
  assessment for sending addresses to LINZ/Google, and the residual distributed-abuse risk are
  business/risk calls I will review and own before submission; I do not treat the model's
  recommendation as a substitute for that review.
- I will read and verify the submitted code and the live deployment myself before the interview;
  every line needs to be explainable.

## 5. Time spent

**TODO (candidate): record the actual focused time spent (the brief asks for this, and asks that it
be honest).**
