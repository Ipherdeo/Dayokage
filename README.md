# Ifedayo Otegbola Portfolio

Static portfolio site deployed on Vercel, with a server-side Anthropic AI assistant.

## Deploy on Vercel

Import the GitHub repository into Vercel. The static site is served from the repository root and `api/portfolio-assistant.mjs` becomes the assistant endpoint at `/api/portfolio-assistant`.

Production metadata uses `https://dayokage.vercel.app/`. If you later add a custom domain, replace that URL consistently in `index.html`, `404.html`, `robots.txt`, `sitemap.xml`, and `llms.txt`.

Set these environment variables in **Project Settings → Environment Variables**. Add them to both **Production** and **Preview** if you want the assistant available in preview deployments.

| Variable | Value |
| --- | --- |
| `ANTHROPIC_API_KEY` | Your Anthropic API key — mark as Sensitive. |
| `ANTHROPIC_MODEL` | `claude-haiku-5-5` (default), the cheapest current model. |
| `ANTHROPIC_EFFORT` | `low` (default). Keeps thinking and output-token spend small. |
| `ASSISTANT_RATE_LIMIT_MAX` | `5` questions per visitor per window. |
| `ASSISTANT_RATE_LIMIT_WINDOW_SECONDS` | `600` (10-minute per-visitor window). |
| `ASSISTANT_COOLDOWN_SECONDS` | `8` seconds between one visitor's questions (`0` disables). |
| `ASSISTANT_DAILY_CAP` | `60` requests per day across the whole deployment, reset at 00:00 UTC (`0` disables). |
| `ASSISTANT_MONTHLY_CAP` | `600` requests per month across the whole deployment, reset on the 1st UTC (`0` disables). |
| `UPSTASH_REDIS_REST_URL` | Optional but recommended shared rate-limit store URL. |
| `UPSTASH_REDIS_REST_TOKEN` | Optional but recommended shared rate-limit store token — mark as Sensitive. |

Do not place API keys in `index.html`, committed `.env` files, GitHub Actions secrets for this site, or browser-side variables. Changing an environment variable requires a new deployment.

`GET /api/portfolio-assistant` reports the active non-secret configuration: whether the key is configured, model, effort, token limit, whether web search is enabled (it is disabled), and the rate-limit/store settings.

Set a spending limit on the Anthropic key in the Anthropic Console as the final backstop. Application limits reduce accidental spend, but only the provider-side limit guarantees a billing ceiling.

## Assistant safeguards

- The assistant uses Anthropic's Messages API with `claude-haiku-5-5` and low thinking effort, capped at 200 output tokens and a 280-character question.
- Web search and other paid tools are not attached. The assistant answers only from the portfolio dossier in `api/portfolio-assistant.mjs`, avoiding Anthropic's separate per-search charges.
- Questions are limited to 280 characters and responses to 200 tokens.
- Each visitor is limited to five questions per ten minutes with an eight-second cooldown.
- The whole site has a 60-request daily cap and a 600-request monthly cap.
- Invalid requests are rejected before any quota is consumed or any paid provider call is made.
- Configure Upstash Redis for those limits to apply across all Vercel Function instances. Without it, the in-memory fallback is only per instance and resets on cold starts.
- Run the local endpoint tests with `node --test tests/portfolio-assistant.test.mjs`.

## Local development

```bash
npx vercel dev
```

Add the variables from `.env.example` to a local `.env` file (git-ignored) for local testing, or test the handler directly with `node --test tests/portfolio-assistant.test.mjs`.
