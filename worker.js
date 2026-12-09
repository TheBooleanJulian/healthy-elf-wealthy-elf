// Healthy Elf Wealthy Elf on Cloudflare Workers: log habits and expenses by just saying them.
//
//   POST /webhook   Telegram updates, checked against WEBHOOK_SECRET
//   GET  /healthz   bot-core health JSON (the bot-core fan-out gates on it); / and /status branded page
//
// A free-text message is classified through thebooleanjulian-llm (use case habit-parse) as a health log
// (sleep/water/workout/mood), an expense, or neither. Logs, XP and streaks live in schema healthy_elf_wealthy_elf
// (Supabase, via Hyperdrive). Days are UTC, as in the Python version.

import { log, api, verifyWebhook, parseCommand, rateLimit, healthz, statusPage, serveBrand } from 'thebooleanjulian-bot-core';
import { withDb, dbCheck } from 'thebooleanjulian-bot-core/db';
import {
  HELP, SYSTEM_PROMPT, UNRECOGNIZED_REPLY, WELCOME, XP_PER_FINANCE_LOG, XP_PER_HEALTH_LOG,
  financeReply, formatStatus, healthReply, nextStreak, parseLog, utcDate
} from './core.js';

const SERVICE = 'healthy-elf-wealthy-elf';

// ── model (thebooleanjulian-llm, over its service binding) ─────────────────
async function classify(env, text) {
  if (!env.LLM) throw new Error('LLM binding missing');
  const res = await env.LLM.fetch('https://llm/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-TBJ-Service': SERVICE, 'X-TBJ-Use-Case': 'habit-parse' },
    body: JSON.stringify({ max_tokens: 300, messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: text }] })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`gateway ${res.status} ${data?.error?.code || ''}`.trim());
  return parseLog(data.choices?.[0]?.message?.content);
}

// ── storage (schema healthy_elf_wealthy_elf) ───────────────────────────────
const db = (env, fn) => withDb(env, null, fn);

const store = {
  ensureUser: (env, id, username) => db(env, (sql) => sql`
    insert into healthy_elf_wealthy_elf.users (telegram_id, username) values (${id}, ${username ?? null})
    on conflict (telegram_id) do update set username = excluded.username`),

  // One transaction: the log, the XP and the streak move together.
  addHealth: (env, id, habit, value, when) => db(env, (sql) => sql.begin(async (tx) => {
    const day = utcDate(when);
    await tx`insert into healthy_elf_wealthy_elf.health_logs (user_id, habit_type, value, logged_at, log_date)
             values (${id}, ${habit}, ${value}, ${when.toISOString()}, ${day})`;
    await tx`update healthy_elf_wealthy_elf.users set health_xp = health_xp + ${XP_PER_HEALTH_LOG} where telegram_id = ${id}`;
    const [row] = await tx`select current_streak, longest_streak, last_logged_date::text as last_logged_date
                           from healthy_elf_wealthy_elf.streaks where user_id = ${id} and habit_type = ${habit} for update`;
    const s = nextStreak(row, day);
    await tx`insert into healthy_elf_wealthy_elf.streaks (user_id, habit_type, current_streak, longest_streak, last_logged_date)
             values (${id}, ${habit}, ${s.current}, ${s.longest}, ${day})
             on conflict (user_id, habit_type) do update set current_streak = excluded.current_streak,
               longest_streak = excluded.longest_streak, last_logged_date = excluded.last_logged_date`;
    return s.current;
  })),

  addFinance: (env, id, entry, when) => db(env, (sql) => sql.begin(async (tx) => {
    await tx`insert into healthy_elf_wealthy_elf.finance_logs (user_id, amount, category, note, logged_at, log_date)
             values (${id}, ${entry.amount}, ${entry.category}, ${entry.note}, ${when.toISOString()}, ${utcDate(when)})`;
    await tx`update healthy_elf_wealthy_elf.users set wealth_xp = wealth_xp + ${XP_PER_FINANCE_LOG} where telegram_id = ${id}`;
  })),

  status: (env, id, when) => db(env, async (sql) => {
    const [user] = await sql`select health_xp, wealth_xp from healthy_elf_wealthy_elf.users where telegram_id = ${id}`;
    const streaks = await sql`select habit_type, current_streak from healthy_elf_wealthy_elf.streaks where user_id = ${id}`;
    // SQLite's date('now', '-7 days'): today and the 7 days before it, in UTC.
    const since = utcDate(when.getTime() - 7 * 86400000);
    const week = await sql`select category, sum(amount)::float8 as total from healthy_elf_wealthy_elf.finance_logs
                           where user_id = ${id} and log_date >= ${since} group by category order by total desc`;
    return {
      health_xp: user?.health_xp ?? 0,
      wealth_xp: user?.wealth_xp ?? 0,
      streaks: Object.fromEntries(streaks.map((r) => [r.habit_type, r.current_streak])),
      week_spend: week.map((r) => ({ category: r.category, total: Number(r.total) }))
    };
  })
};

// ── telegram ───────────────────────────────────────────────────────────────
const send = (env, chatId, text, extra = {}) => api(env, 'sendMessage', { chat_id: chatId, text, ...extra });

async function onText(env, message, when) {
  const user = message.from;
  let entry;
  try {
    entry = await classify(env, message.text);
  } catch (err) {
    log.error('classification failed', { error: err.message });
    entry = { type: 'unrecognized' }; // as before: any failure asks the user to rephrase
  }
  if (entry.type === 'health') {
    const streak = await store.addHealth(env, user.id, entry.habit_type, entry.value, when);
    return send(env, message.chat.id, healthReply(entry, streak));
  }
  if (entry.type === 'finance') {
    await store.addFinance(env, user.id, entry, when);
    return send(env, message.chat.id, financeReply(entry));
  }
  return send(env, message.chat.id, UNRECOGNIZED_REPLY);
}

// Every log is a model call: a generous cap that still stops a runaway loop or a spammer.
const limitedText = rateLimit((ctx) => onText(ctx.env, ctx.message, ctx.when), {
  calls: 20, period: 60, key: 'log',
  message: '⏳ Easy there, elf! Give it a minute and try again.',
  reply: (ctx, text) => send(ctx.env, ctx.message.chat.id, text)
});

async function onMessage(env, message, when) {
  const user = message.from;
  if (!user || typeof message.text !== 'string') return undefined; // text only, as before
  const cmd = parseCommand(message.text, env.BOT_USERNAME);
  if (cmd?.name === 'help') return send(env, message.chat.id, HELP);
  await store.ensureUser(env, user.id, user.username);
  if (cmd?.name === 'start') return send(env, message.chat.id, WELCOME);
  if (cmd?.name === 'status') return send(env, message.chat.id, formatStatus(await store.status(env, user.id, when)), { parse_mode: 'Markdown' });
  if (cmd || message.text.startsWith('/')) return undefined; // other commands: ignored, as before
  return limitedText({ env, message, from: user, when });
}

export async function handleUpdate(env, update, when = new Date()) {
  try {
    if (update.message) await onMessage(env, update.message, when);
  } catch (err) {
    // Never let one bad update fail the webhook: Telegram would retry it forever.
    log.error('update failed', { update_id: update.update_id, error: err.message });
  }
}

// ── http ───────────────────────────────────────────────────────────────────
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    const brand = serveBrand(request);
    if (brand) return brand;
    if (pathname === '/healthz') {
      return healthz(env, { checks: { postgres: await dbCheck(env, ctx), gateway: env.LLM ? 'ok' : 'FAIL: LLM binding missing' } });
    }
    if (pathname === '/' || pathname === '/status') {
      return statusPage(env, {
        name: 'Healthy Elf Wealthy Elf',
        username: env.BOT_USERNAME ? `@${env.BOT_USERNAME}` : '',
        icon: '🧝',
        description: 'Say what you did ("slept 7.5 hrs", "$12 lunch"): it becomes a health or expense log, with XP and streaks.',
        ok: (await dbCheck(env, ctx)) === 'ok',
        commands: [['/status', 'XP, streaks and the last 7 days of spending'], ['/help', 'What you can log']]
      });
    }
    if (pathname === '/webhook' && request.method === 'POST') {
      if (!verifyWebhook(request, env)) return new Response('forbidden', { status: 403 });
      const update = await request.json().catch(() => null);
      if (update) ctx.waitUntil(handleUpdate(env, update));
      return new Response('ok');
    }
    return new Response('not found', { status: 404 });
  }
};
