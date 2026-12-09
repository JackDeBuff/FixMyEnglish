# FixMyEnglish — CYBERSEC 590 Assignment 1

Paste English text → pick a register mode → one call to an OpenAI-compatible
LLM endpoint (Duke AI Gateway by design) → three ranked rewrites with why-notes
and copy buttons. Graded artifact for a Duke course (20 pts), **submitted
2026-08-27**; deployed live at fixmyenglish.supawich.workers.dev as a Cloudflare
Container running the same Dockerfile. [README.md](README.md) is the authority
on running/config; [assignment1.md](assignment1.md) is the rubric. Full
decision history: `~/.claude/plans/nevermind-i-have-my-bubbly-planet.md`.

## Where things stand (update this when it changes)

- **No longer a class project (owner, 2026-12-09).** It was submitted
  2026-08-27; now it's Jack's personal tool (~5–6 uses a day). The graded
  rules about the lockfile and Dockerfile no longer constrain changes.
- **The live site is a plain Cloudflare Worker** (`cloudflare/src/index.ts`,
  rewritten 2026-12-09 at his request: "get rid of Docker Desktop"). No
  container, no Docker: `cd cloudflare && npx wrangler deploy` is the whole
  deploy. It serves `app/static/index.html` as a static asset and implements
  `/api/modes` and `/api/fix` itself. Modes and the system prompt live in
  `cloudflare/src/modes.json` (exported once from the Python app; **this JSON
  is now the source of truth for the live site**).
- **Providers on the live site:** Claude (`CLAUDE_MODEL`, his own Anthropic
  key in the `ANTHROPIC_API_KEY` Worker secret; he says he gets $100/month of
  free API credit) answers first; Workers AI `@cf/zai-org/glm-5.3` through the
  `AI` binding (no token) answers if Claude fails or no key is set. Response
  carries `"provider": "claude" | "workers-ai"`.
- **Limits:** `Limiter` Durable Object: 10 fixes/min per IP (memory) and
  `DAILY_CAP=30` per rolling 24h (persisted). The cap bounds Claude spend
  (about $5/month at most on Sonnet) and keeps the backup inside Workers AI's
  free 10k Neurons/day.
- **Duke AI Gateway: ignored (owner, 2026-12-09).** Unreliable since the
  2026-09-07 outage and never reachable from Cloudflare's servers. Only the
  archived Python app (`app/`, Dockerfile) still defaults to it.
- **Workers AI retires models without warning** (`glm-5.3-flash` got a 410 on
  2026-11-20). If the backup fails: `npx wrangler ai models | grep glm`.
- History worth keeping: on 2026-11-24 a Worker relay (`outboundByHost`) and a
  `@cloudflare/containers` upgrade both broke the old container setup after a
  restart. Moot now that there is no container, but the lesson stands: test
  after a restart/redeploy before calling a fix done.

## Standing rules (owner's instructions — do not drift)

- **No AI co-author trailers on commits. Ever.** No `Co-Authored-By: Claude`,
  no "Generated with Claude Code" lines. Jack documents the AI/human split
  himself in the README's **AI Assistance** section — leave that section to him.
- **The key never enters source or shell commands.** `DUKE_AI_GATEWAY_KEY`
  lives in `.env` (gitignored) locally and in Space secrets in production.
  Before any push: `git grep sk-` may match only the `.env.example`
  placeholder and this line — anything else is a leak. Don't paste the key
  into curl commands either — write a script that reads the env instead.
- **Casual/Gen Z modes must NOT "correct" texting style.** Lowercase,
  missing periods, abbreviations are the register, not errors — this is the
  owner's original spec and the app's whole point. Any prompt edit must keep it.
- **AAVE mode is expressive-but-authentic** (owner's spec, revised 2026-08-26:
  he asked for more colorful, bolder output). The hard lines that remain: no
  slurs ever (n-word in any form), no eye-dialect respellings, no minstrel
  phrasing — fluent-speaker-with-personality, not costume. LinkedIn mode is
  deliberately full satire (same-day decision); don't "professionalize" it back.

## Layout

The live site is the Worker in `cloudflare/`. The FastAPI app in `app/` is the archived class version (same UI file):

| File | Job |
|---|---|
| `app/modes.py` | The 8 modes; each carries a `style_card` injected into the system prompt. Add a mode = add one entry here, nothing else. |
| `app/llm.py` | Primary provider (`GATEWAY_BASE_URL`, default Duke; `MODEL_NAME`, default `gpt-6-luna`) then optional fallback (`FALLBACK_*`), with a cooldown on primary failure. Strict-JSON prompt, fence-stripping parser. `LLM_EXTRA_BODY` / `FALLBACK_EXTRA_BODY` are JSON merged into requests (used for `reasoning_effort`). `fix_text` returns `(results, provider_name)`. |
| `app/ratelimit.py` | In-memory per-IP 10/min + global 300/day. Public Space, metered key — that's why it exists. |
| `app/main.py` | Routes: `/` (static), `/api/modes`, `POST /api/fix`. Client IP = first hop of `x-forwarded-for` (HF proxy). |
| `cloudflare/src/index.ts` + `modes.json` | **The live site's backend** (Worker): validation, `Limiter` DO, Claude then Workers AI, JSON parsing. |
| `app/static/index.html` | The whole UI, inline CSS/JS. Icons are inlined Lucide SVGs — no emoji as UI glyphs. |

## Run / verify

```bash
uv run uvicorn app.main:app --port 7860        # local
docker build -t fixmyenglish . && docker run --env-file .env -p 7860:7860 fixmyenglish
```

- `uv sync --frozen` must succeed on a clean machine — the lockfile is a
  5-point rubric line; commit `uv.lock` with any dependency change.
- The Dockerfile must keep working with plain `docker build` + `docker run`
  (another 5 points): port **7860**, non-root user (HF requirement),
  `.env` never baked into the image (`.dockerignore` handles it).
- The two bullets above describe the archived Python app. The live site
  deploys with `cd cloudflare && npx wrangler deploy` (no Docker). Worker logs:
  `npx wrangler tail`, or the dashboard. Live URL:
  fixmyenglish.supawich.workers.dev.
- **Never verify a workers.dev URL with curl from this sandbox** — the
  sandbox egress proxy sits on Cloudflare and every `*.workers.dev` request
  returns 404 `error code: 1042` regardless of the site's real state. Use the
  Browser pane. (Cost an hour and a false "your subdomain is broken" claim.)

## Gotchas already paid for

- The Duke Gateway model catalog + pricing lives at OIT KB0038832 (NetID
  login may be required). `gpt-5.6-luna` = $1/$6 per 1M tokens; a fix costs
  ~$0.003. `duke-current` is an alias that tracks a current model.
- `uv init --bare` created a virtual (non-package) project — `uv sync`
  installs only deps, which is why the Dockerfile can `CMD` the venv's
  uvicorn directly without installing the project itself.
- RTK hook rewrites some shell commands (`git status` → `rtk git status`);
  don't parse its output in pipes.
