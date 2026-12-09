// Healthy Elf Wealthy Elf: prompt, texts, parsing and message formatting. Pure, no I/O (test/core.test.js).
// Prompt and replies are carried over unchanged from the Python bot.

export const XP_PER_HEALTH_LOG = 10;
export const XP_PER_FINANCE_LOG = 10;
export const HEALTH_HABIT_TYPES = ["sleep", "water", "workout", "mood"];

export const SYSTEM_PROMPT = `You classify a short message from a habit + finance tracking bot
called "Healthy Elf Wealthy Elf". The message is either:

1. A HEALTH log about one of: sleep, water, workout, mood
2. A FINANCE log about a expense (amount spent + category)
3. UNRECOGNIZED if it's neither (e.g. small talk, a command, gibberish)

Respond with ONLY a raw JSON object, no markdown fences, no preamble. Schema:

For health:
{"type": "health", "habit_type": "sleep|water|workout|mood", "value": "<short human-readable value, e.g. '7.5 hours', '1.5L', 'yes', 'good'>"}

For finance:
{"type": "finance", "amount": <number>, "category": "<short lowercase category, e.g. food, transport, shopping, bills>", "note": "<short note or null>"}

For unrecognized:
{"type": "unrecognized"}

Examples:
"slept 7.5 hrs" -> {"type": "health", "habit_type": "sleep", "value": "7.5 hours"}
"drank 2L water today" -> {"type": "health", "habit_type": "water", "value": "2L"}
"gym for 45 min" -> {"type": "health", "habit_type": "workout", "value": "45 min"}
"feeling great today" -> {"type": "health", "habit_type": "mood", "value": "great"}
"$12 lunch at toast box" -> {"type": "finance", "amount": 12, "category": "food", "note": "lunch at toast box"}
"spent 45 on grab rides" -> {"type": "finance", "amount": 45, "category": "transport", "note": "grab rides"}
"hey how are you" -> {"type": "unrecognized"}
`;

export const WELCOME = "🧝‍♀️💰 Welcome to Healthy Elf Wealthy Elf!\n\nJust tell me things naturally:\n  \"slept 7.5 hrs\"\n  \"drank 1.5L water\"\n  \"gym 45 min\"\n  \"feeling good today\"\n  \"$12 lunch at toast box\"\n\nI'll sort it into your Healthy Elf or Wealthy Elf stats automatically.\nUse /status anytime to check your XP and streaks.";

export const HELP = "You can log:\n🩺 Health: sleep, water, workout, mood — just describe it naturally\n💸 Finance: any expense — \"$amount for what\"\n\nCommands:\n/status - your current XP, streaks, and weekly spend\n/help - this message";

export const UNRECOGNIZED_REPLY =
  "Hmm, I couldn't tell if that was a health or finance log. " +
  'Try something like "slept 7 hrs" or "$12 lunch". Use /help for examples.';

// The model's reply -> { type: 'health', habit_type, value } | { type: 'finance', amount, category, note } |
// { type: 'unrecognized' }. Anything malformed is 'unrecognized', so the bot asks the user to rephrase.
export function parseLog(raw) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw ?? '').replaceAll('```json', '').replaceAll('```', '').trim());
  } catch {
    return { type: 'unrecognized' };
  }
  if (parsed?.type === 'health') {
    const value = String(parsed.value ?? '').trim();
    if (!HEALTH_HABIT_TYPES.includes(parsed.habit_type) || !value) return { type: 'unrecognized' };
    return { type: 'health', habit_type: parsed.habit_type, value };
  }
  if (parsed?.type === 'finance') {
    const amount = Number(parsed.amount);
    const category = String(parsed.category ?? '').trim();
    if (!Number.isFinite(amount) || amount < 0 || amount >= 1e10 || !category) return { type: 'unrecognized' };
    const note = parsed.note == null || String(parsed.note).trim() === '' ? null : String(parsed.note);
    return { type: 'finance', amount: Math.round(amount * 100) / 100, category, note };
  }
  return { type: 'unrecognized' };
}

const DAY = 86400000;
export const utcDate = (when) => new Date(when).toISOString().slice(0, 10);

// Streak after logging on logDate (YYYY-MM-DD), given the stored row (or null). Same rules as the Python bot:
// same day = unchanged, the next day = +1, any gap = back to 1.
export function nextStreak(row, logDate) {
  if (!row) return { current: 1, longest: 1 };
  const last = row.last_logged_date ? utcDate(row.last_logged_date) : null;
  let current;
  if (last === logDate) current = row.current_streak;
  else if (last && (Date.parse(logDate) - Date.parse(last)) / DAY === 1) current = row.current_streak + 1;
  else current = 1;
  return { current, longest: Math.max(row.longest_streak, current) };
}

const money = (n) => Number(n).toFixed(2);

export const healthReply = (log, streak) =>
  `🧝 Logged ${log.habit_type}: ${log.value}\n🔥 Streak: ${streak} day(s) — +${XP_PER_HEALTH_LOG} Health XP`;

export const financeReply = (log) =>
  `💰 Logged $${money(log.amount)} — ${log.category}${log.note ? ` (${log.note})` : ''}\n+${XP_PER_FINANCE_LOG} Wealth XP`;

// /status, Telegram legacy Markdown as before.
export function formatStatus(s) {
  const lines = ['📊 *Elf Status*', `🧝 Healthy Elf XP: ${s.health_xp}`, `💰 Wealthy Elf XP: ${s.wealth_xp}`, '', '🔥 Streaks:'];
  const streaks = Object.entries(s.streaks);
  if (streaks.length) for (const [habit, n] of streaks) lines.push(`  ${habit}: ${n} day(s)`);
  else lines.push('  none yet — log something!');
  lines.push('', '💸 Last 7 days spend:');
  if (s.week_spend.length) for (const r of s.week_spend) lines.push(`  ${r.category}: $${money(r.total)}`);
  else lines.push('  no expenses logged yet');
  return lines.join('\n');
}
