<p align="center"><img src=".github/assets/hero.png" alt="Healthy Elf Wealthy Elf: Telegram bot that parses meals and spending with Claude" width="100%"></p>

<div align="center">

# Healthy Elf Wealthy Elf 🧝‍♀️💰

**Telegram bot that turns free-text messages into health and finance logs, with XP and streaks.**

![Cloudflare Workers](https://img.shields.io/badge/-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Telegram](https://img.shields.io/badge/-Telegram-26A5E4?logo=telegram&logoColor=white)
![Claude AI](https://img.shields.io/badge/-Claude%20AI-D97706)
![FastAPI](https://img.shields.io/badge/-FastAPI-009688?logo=fastapi&logoColor=white)
![License](https://img.shields.io/badge/license-AGPLv3%20%2B%20Commercial-00D4C8.svg)

</div>

---

## What it does

Healthy Elf Wealthy Elf is a Telegram bot that tracks personal health habits (sleep, water, workout, mood) and finances (expenses) through plain free-text logging — no forms, no menus. Just tell it "slept 7.5 hrs" or "$12 lunch at toast box" and a language model (through the fleet's LLM gateway) parses the message into a structured entry. Health logs build daily streaks and Healthy Elf XP; expense logs build Wealthy Elf XP. `/status` shows your current XP, streaks, and the last 7 days' spend by category.

## Features

- Free-text logging for both health and finance — the model parses your message into a structured entry (habit type/amount + category)
- Daily streak tracking per health habit (sleep, water, workout, mood)
- Combined XP counters: Healthy Elf XP and Wealthy Elf XP (+10 per logged entry in the MVP)
- `/status` — current XP, streaks, and last 7 days' spend by category
- `/start` and `/help` commands with example prompts
- Postgres storage (Supabase), one transaction per log so XP and streaks never drift
- Runs as a Cloudflare Worker: Telegram webhook with a secret token

## Tech Stack

| Layer | Choice |
|---|---|
| Bot | Cloudflare Worker (webhook), [thebooleanjulian-bot-core](https://github.com/TheBooleanJulian/thebooleanjulian-bot-core) JS edition |
| AI parsing | [thebooleanjulian-llm](https://github.com/TheBooleanJulian/thebooleanjulian-llm) gateway, use case `habit-parse` |
| Storage | Supabase Postgres via Hyperdrive, schema `healthy_elf_wealthy_elf` |
| Hosting | Cloudflare Workers |

## Screenshots

Demo chat with sample data, drawn from the bot's own message code. It is not a capture of a real Telegram conversation.

![Demo chat: logging sleep and a meal, then asking for the status summary](docs/screenshots/demo-chat.png)

## Quick Start

```bash
git clone https://github.com/TheBooleanJulian/healthy-elf-wealthy-elf
cd healthy-elf-wealthy-elf
npm install
npm test            # the whole flow against an embedded Postgres, gateway and Telegram faked
```

## Configuration

Secrets (`npx wrangler secret put <NAME>`; for `npx wrangler dev`, put them in a `.dev.vars` file):

| Secret | Description |
|---|---|
| `BOT_TOKEN` | Bot token from @BotFather (was `TELEGRAM_BOT_TOKEN`) |
| `WEBHOOK_SECRET` | Any long random string; Telegram sends it back on every update |

There is no model key any more: the gateway holds the provider keys.

## Deployment

1. **Database.** In `thebooleanjulian-db`: `node scripts/apply.mjs <supabase.env> --only 20261210090200`, then `node scripts/provision.mjs <supabase.env> healthy_elf_wealthy_elf <secrets/db>`. It prints a Hyperdrive id.
2. **Config.** Put that id in `wrangler.jsonc`, uncomment `hyperdrive` and `routes`, and set `BOT_USERNAME`.
3. **Secrets** above, then `npx wrangler deploy`; `/healthz` should say `ok` twice.
4. **Webhook.** `https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://healthy-elf-wealthy-elf.thebooleanjulian.dev/webhook&secret_token=<WEBHOOK_SECRET>`, then shut down the Zeabur service.
5. Optional: copy existing data from the old SQLite file (same tables and columns).
6. Add the repo to `thebooleanjulian-bot-core/deploy/workers-fleet.json` so bot-core updates redeploy it.

## Project Structure

```
healthy-elf-wealthy-elf/
├── worker.js      # webhook, commands, gateway + database calls
├── core.js        # prompt, texts, reply parsing, streak rules, /status formatting (pure)
├── schema.sql     # copy of the thebooleanjulian-db migration, for tests
├── wrangler.jsonc
└── test/
```

## Status / Roadmap

- [x] Free-text health + finance logging via Claude
- [x] Daily streaks per health habit
- [x] Healthy Elf XP / Wealthy Elf XP counters
- [x] `/status` summary command
- [x] Polling (dev) and FastAPI webhook (production) modes
- [x] Ported to a Cloudflare Worker on the fleet LLM gateway, with tests and CI
- [ ] Budgets & warnings — per-category monthly limits, soft alerts when close to over
- [ ] Weekly digest — auto-posted Sunday summary (health streaks + spend breakdown)
- [ ] Achievements/badges — 30-day streaks, under-budget-4-weeks, etc.
- [ ] Savings rate tracking — Wealthy Elf XP tied to hitting savings goals, not just logging
- [ ] Photo-based logging — snap a receipt or meal photo, Claude extracts the data
- [ ] Mini webapp dashboard

## Changelog

- **2026-12-10** — Ported from FastAPI + SQLite on Zeabur to a Cloudflare Worker with Supabase Postgres. Model calls go through the thebooleanjulian-llm gateway; the webhook now requires a secret token; each log is one transaction; malformed model replies are treated as unrecognised; a generous per-user rate limit.
- **Jul 2026** — Initial release: free-text health/finance logging via Claude, streaks, XP counters, `/status`, and both polling and FastAPI webhook run modes

<!-- tbj:license:start · managed by tbj-brand — edits inside are overwritten -->
## License

This project is dual licensed.

- **Community Edition** — [GNU Affero General Public License v3 (AGPLv3)](LICENSE). Free to use, modify, and self-host. If you distribute a modified version or run it as a network service, you must make the corresponding source available.
- **Commercial License** — for organisations that want to embed, modify, or distribute this software without AGPLv3's obligations. See [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).
<!-- tbj:license:end -->

---

<div align="center">
<sub>Built by <a href="https://github.com/TheBooleanJulian">@TheBooleanJulian</a></sub>
</div>
