// node --test   worker.js against a real (embedded) Postgres: PGlite runs schema.sql, and a small adapter gives it the
// postgres.js tagged-template shape (env.SQL, as bot-core/db allows), including sql.begin. The gateway is a fake and
// global fetch is stubbed for Telegram.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { _resetRateLimits } from 'thebooleanjulian-bot-core';
import worker, { handleUpdate } from '../worker.js';
import { formatStatus, nextStreak, parseLog } from '../core.js';

let pg;
before(async () => {
  pg = new PGlite();
  await pg.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
});
beforeEach(async () => {
  _resetRateLimits();
  await pg.exec('truncate healthy_elf_wealthy_elf.users, healthy_elf_wealthy_elf.health_logs, healthy_elf_wealthy_elf.finance_logs, healthy_elf_wealthy_elf.streaks restart identity cascade');
});

const sql = async (strings, ...values) => {
  const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
  return (await pg.query(text, values)).rows;
};
sql.end = async () => {};
sql.begin = async (fn) => {
  await pg.exec('begin');
  try {
    const out = await fn(sql);
    await pg.exec('commit');
    return out;
  } catch (err) {
    await pg.exec('rollback');
    throw err;
  }
};
const one = async (q) => (await pg.query(q)).rows[0];

function setup(replies = []) {
  const sent = [];
  const llm = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!u.includes('api.telegram.org')) throw new Error(`unexpected fetch ${u}`);
    sent.push({ method: u.split('/').pop(), body: JSON.parse(init.body || '{}') });
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  const env = {
    SQL: sql, BOT_TOKEN: '123:abc', WEBHOOK_SECRET: 's3', BOT_USERNAME: 'elfbot',
    LLM: {
      fetch: async (_u, init) => {
        llm.push({ useCase: init.headers['X-TBJ-Use-Case'], service: init.headers['X-TBJ-Service'], body: JSON.parse(init.body) });
        const r = replies.shift();
        if (r === 'FAIL') return Response.json({ error: { code: 'all_providers_failed' } }, { status: 502 });
        return Response.json({ choices: [{ message: { content: typeof r === 'string' ? r : JSON.stringify(r) } }] });
      }
    }
  };
  return { env, sent, llm, last: () => sent.at(-1).body.text };
}
const msg = (text, from = 42) => ({ update_id: 1, message: { message_id: 10, from: { id: from, username: 'jul' }, chat: { id: from, type: 'private' }, text } });
const day = (d) => new Date(`2026-12-${String(d).padStart(2, '0')}T10:00:00Z`);

test('parseLog validates the model reply', () => {
  assert.deepEqual(parseLog('{"type":"health","habit_type":"sleep","value":"7.5 hours"}'), { type: 'health', habit_type: 'sleep', value: '7.5 hours' });
  assert.deepEqual(parseLog('```json\n{"type":"finance","amount":"12","category":"food","note":"lunch"}\n```'), { type: 'finance', amount: 12, category: 'food', note: 'lunch' });
  assert.equal(parseLog('{"type":"finance","amount":12.345,"category":"food","note":null}').amount, 12.35);
  assert.equal(parseLog('{"type":"health","habit_type":"steps","value":"9000"}').type, 'unrecognized');
  assert.equal(parseLog('{"type":"finance","amount":"lots","category":"food"}').type, 'unrecognized');
  assert.equal(parseLog('nope').type, 'unrecognized');
});

test('streak rules: same day unchanged, next day +1, gap resets', () => {
  assert.deepEqual(nextStreak(null, '2026-12-01'), { current: 1, longest: 1 });
  const row = { current_streak: 3, longest_streak: 5, last_logged_date: '2026-12-01' };
  assert.deepEqual(nextStreak(row, '2026-12-01'), { current: 3, longest: 5 });
  assert.deepEqual(nextStreak(row, '2026-12-02'), { current: 4, longest: 5 });
  assert.deepEqual(nextStreak(row, '2026-12-04'), { current: 1, longest: 5 });
  assert.deepEqual(nextStreak({ ...row, last_logged_date: '2026-12-31' }, '2027-01-01'), { current: 4, longest: 5 });
});

test('/start registers, /help does not', async () => {
  const s = setup();
  await handleUpdate(s.env, msg('/help'));
  assert.match(s.last(), /You can log:/);
  assert.equal((await one('select count(*)::int as n from healthy_elf_wealthy_elf.users')).n, 0);
  await handleUpdate(s.env, msg('/start'));
  assert.match(s.last(), /Welcome to Healthy Elf Wealthy Elf/);
  assert.equal((await one('select username from healthy_elf_wealthy_elf.users')).username, 'jul');
});

test('health logs build a streak and XP', async () => {
  const sleep = { type: 'health', habit_type: 'sleep', value: '7 hours' };
  const s = setup([sleep, sleep, sleep, sleep]);
  await handleUpdate(s.env, msg('slept 7 hrs'), day(1));
  assert.equal(s.llm[0].useCase, 'habit-parse');
  assert.equal(s.llm[0].service, 'healthy-elf-wealthy-elf');
  assert.equal(s.llm[0].body.messages[1].content, 'slept 7 hrs');
  assert.equal(s.last(), '🧝 Logged sleep: 7 hours\n🔥 Streak: 1 day(s) — +10 Health XP');
  await handleUpdate(s.env, msg('slept 7 hrs'), day(1));
  assert.match(s.last(), /Streak: 1 day/);
  await handleUpdate(s.env, msg('slept 7 hrs'), day(2));
  assert.match(s.last(), /Streak: 2 day/);
  await handleUpdate(s.env, msg('slept 7 hrs'), day(5));
  assert.match(s.last(), /Streak: 1 day/);
  const st = await one('select current_streak, longest_streak from healthy_elf_wealthy_elf.streaks');
  assert.deepEqual(st, { current_streak: 1, longest_streak: 2 });
  assert.equal((await one('select health_xp from healthy_elf_wealthy_elf.users')).health_xp, 40);
});

test('expenses, unrecognised messages, gateway failures', async () => {
  const s = setup([
    { type: 'finance', amount: 12, category: 'food', note: 'lunch at toast box' },
    { type: 'finance', amount: 45.5, category: 'transport', note: null },
    { type: 'unrecognized' },
    'FAIL'
  ]);
  await handleUpdate(s.env, msg('$12 lunch at toast box'), day(10));
  assert.equal(s.last(), '💰 Logged $12.00 — food (lunch at toast box)\n+10 Wealth XP');
  await handleUpdate(s.env, msg('45.50 grab'), day(10));
  assert.equal(s.last(), '💰 Logged $45.50 — transport\n+10 Wealth XP');
  await handleUpdate(s.env, msg('hey how are you'), day(10));
  assert.match(s.last(), /couldn't tell if that was a health or finance log/);
  await handleUpdate(s.env, msg('slept 7'), day(10));
  assert.match(s.last(), /couldn't tell/);
  assert.equal((await one('select wealth_xp from healthy_elf_wealthy_elf.users')).wealth_xp, 20);
  await handleUpdate(s.env, msg('/unknown'), day(10));
  assert.equal(s.llm.length, 4);
});

test('/status: XP, streaks and the last 7 days of spend', async () => {
  const s = setup([
    { type: 'finance', amount: 10, category: 'food', note: null },
    { type: 'finance', amount: 5, category: 'food', note: null },
    { type: 'finance', amount: 99, category: 'bills', note: null },
    { type: 'health', habit_type: 'water', value: '2L' }
  ]);
  await handleUpdate(s.env, msg('a'), day(1)); // 9 days before day 10: outside the window
  await handleUpdate(s.env, msg('b'), day(3)); // exactly 7 days before: inside, as SQLite's date('now','-7 days')
  await handleUpdate(s.env, msg('c'), day(10));
  await handleUpdate(s.env, msg('d'), day(10));
  await handleUpdate(s.env, msg('/status@elfbot'), day(10));
  assert.equal(s.sent.at(-1).body.parse_mode, 'Markdown');
  assert.equal(s.last(), formatStatus({ health_xp: 10, wealth_xp: 30, streaks: { water: 1 }, week_spend: [{ category: 'bills', total: 99 }, { category: 'food', total: 5 }] }));
  assert.match(s.last(), /bills: \$99\.00\n {2}food: \$5\.00$/);
});

test('rate limit, webhook secret, healthz', async () => {
  const s = setup(Array(25).fill({ type: 'unrecognized' }));
  for (let i = 0; i < 21; i++) await handleUpdate(s.env, msg('x'));
  assert.equal(s.llm.length, 20);
  assert.match(s.last(), /Easy there, elf/);
  const res = await worker.fetch(new Request('https://x/webhook', { method: 'POST', body: '{}', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'no' } }), s.env, {});
  assert.equal(res.status, 403);
  const hz = await (await worker.fetch(new Request('https://x/healthz'), s.env, { waitUntil() {} })).json();
  assert.equal(hz.checks.postgres, 'ok');
});
