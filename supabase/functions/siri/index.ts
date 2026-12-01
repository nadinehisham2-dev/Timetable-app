// Timetable × Siri: an Apple Shortcut sends what you said, e.g.
//   "take my laptop on Wednesday before I go to uni"
// and this adds it to your timetable with a reminder. The existing Reminders function then
// sends the notification at the right time.
// Deploy with "Verify JWT" OFF: the Shortcut proves who you are with your personal Siri key
// (made in the app: 🔔 Reminders → Siri), not with a sign-in.

/* ---------- dates in Alexandria time ---------- */
const pad = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parseU = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const addDays = (s, n) => { const d = parseU(s); d.setUTCDate(d.getUTCDate() + n); return isoOf(d); };
const toMin = t => { if (!t) return null; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const hm = v => `${pad(Math.floor(v / 60) % 24)}:${pad(v % 60)}`;
function cairoOffset(y, m, d) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone:'Africa/Cairo', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).formatToParts(new Date(Date.UTC(y, m, d, 12)));
    const g = k => +parts.find(x => x.type === k).value;
    const off = (Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - Date.UTC(y, m, d, 12)) / 36e5;
    return isFinite(off) ? Math.round(off * 4) / 4 : 2;
  } catch (_) { return 2; }
}
function cairoNow() {   // { date:'YYYY-MM-DD', min: minutes since midnight }
  const n = Date.now(), d = new Date(n), off = cairoOffset(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const c = new Date(n + off * 36e5);
  return { date: isoOf(c), min: c.getUTCHours() * 60 + c.getUTCMinutes() };
}
function weekNo(iso) { const dn = parseU(iso).getTime() / 864e5; return Math.floor((dn - (new Date(dn * 864e5).getUTCDay() + 1) % 7) / 7); }
function occurs(e, date) {   // same rules as the app
  if (!e.repeat) return e.date === date;
  if ((e.skip || []).includes(date)) return false;
  if ((e.extra || []).includes(date)) return true;
  if (date < e.date) return false;
  if (e.repeat.until && date > e.repeat.until) return false;
  const d = parseU(date), r = e.repeat, anchor = r.anchor || e.date, dow = d.getUTCDay();
  if (r.freq === 'daily') return true;
  if (r.freq === 'weekly') { if (!(r.days || []).includes(dow)) return false; const n = r.every || 1; return n === 1 || ((weekNo(date) - weekNo(anchor)) % n + n) % n === 0; }
  if (r.freq === 'monthly') return d.getUTCDate() === parseU(anchor).getUTCDate();
  if (r.freq === 'monthNth') {
    if (!(r.days || []).includes(dow)) return false;
    const day = d.getUTCDate(), nth = Math.ceil(day / 7), last = day + 7 > new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return (r.nths || []).some(k => k === nth || (k === -1 && last));
  }
  return false;
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function fmtTime(mins) { let h = Math.floor(mins / 60) % 24, m = mins % 60; const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return m ? `${h}:${pad(m)}${ap}` : `${h}${ap}`; }
function sayDate(date, today) {
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  const d = parseU(date);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
const uid = () => Math.random().toString(36).slice(2, 10);
const reEsc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ---------- understanding what was said ---------- */
const DOW = { sun:0, mon:1, tue:2, wed:3, thu:4, fri:5, sat:6 };
const MON = { jan:0, feb:1, mar:2, apr:3, may:4, jun:5, jul:6, aug:7, sep:8, oct:9, nov:10, dec:11 };
function to24(h, m, suf) { h = +h; m = +(m || 0); if (suf) { suf = suf[0].toLowerCase(); h = h % 12 + (suf === 'p' ? 12 : 0); } return h * 60 + m; }
function guessHour(h, m) { h = +h; if (h > 12 || h === 0) return h * 60 + +(m || 0); return to24(h, m, h === 12 || h <= 6 ? 'p' : 'a'); }

// Does a spoken word refer to this place? ("university" → Uni, "the clinic" → Clinic)
function placeMatch(word, name) {
  const w = word.toLowerCase(), n = name.toLowerCase().trim();
  if (!n) return false;
  if (w === n) return true;
  return n.length >= 3 && w.length >= 3 && (w.startsWith(n) || n.startsWith(w));
}

function understand(text, places, now) {
  let s = ' ' + String(text || '').replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim() + ' ';
  const o = { date: null, time: null, placeId: null, task: '' };
  const take = (re, fn) => { const m = s.match(re); if (m) { s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length); fn && fn(m); } return m; };

  take(/^\s*(?:hey\s+siri[, ]*)?(?:please\s+)?(?:can you\s+)?(?:remind\s+me\s+(?:to\s+)?|reminder\s+(?:to\s+)?|don'?t\s+(?:let\s+me\s+)?forget\s+(?:to\s+)?|remember\s+(?:to\s+)?|add\s+)/i);

  // Place: try multi-word place names first, then single words
  const sorted = [...places].sort((a, b) => b.name.length - a.name.length);
  // "before I go to uni" / "at the clinic" say where; "my gym bag" / "the clinic rent" are part of the task
  const lead = '(?:\\s*(?:before|when|as)\\s+(?:i\\s+)?(?:go(?:ing)?|leave|leaving|head(?:ing)?|get(?:ting)?)?\\s*(?:to|for)?|\\s*(?:at|to|for|in))\\s*(?:the|my)?\\s*';
  const tail = '(?=\\s*(?:$|[,.;]|(?:on|at|by|this|next|tomorrow|today|tonight|(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*)\\b|in\\s+the\\b|\\d))';
  const findPlace = word => take(new RegExp(`${lead}\\b${reEsc(word)}\\b`, 'i')) || take(new RegExp(`^\\s*(?:the|my)?\\s*${reEsc(word)}\\b${tail}`, 'i'));
  for (const p of sorted) {
    if (p.name.trim().includes(' ') && new RegExp(`\\b${reEsc(p.name.trim())}\\b`, 'i').test(s)) { findPlace(p.name.trim()); o.placeId = p.id; break; }
  }
  if (!o.placeId) {
    for (const w of s.match(/[a-z؀-ۿ]+/gi) || []) {
      const p = sorted.find(p => placeMatch(w, p.name));
      if (p) { findPlace(w); o.placeId = p.id; break; }
    }
  }

  // Day
  const today = now.date;
  take(/\b(?:on\s+)?(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/i, () => { o.date = today; });
  take(/\b(?:on\s+)?(?:the\s+day\s+after\s+tomorrow|after\s+tomorrow)\b/i, () => { o.date = addDays(today, 2); });
  take(/\b(?:on\s+)?(?:tomorrow|tmrw)(?:\s+(?:morning|afternoon|evening|night))?\b/i, () => { o.date = addDays(today, 1); });
  take(/\b(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i, m => {
    const y = +today.slice(0, 4); let d = isoOf(new Date(Date.UTC(y, MON[m[2].toLowerCase()], +m[1])));
    if (d < today) d = isoOf(new Date(Date.UTC(y + 1, MON[m[2].toLowerCase()], +m[1]))); o.date = d; });
  if (!o.date) take(/\b(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/i, m => {
    const y = +today.slice(0, 4); let d = isoOf(new Date(Date.UTC(y, MON[m[1].toLowerCase()], +m[2])));
    if (d < today) d = isoOf(new Date(Date.UTC(y + 1, MON[m[1].toLowerCase()], +m[2]))); o.date = d; });
  if (!o.date) take(/\b(?:on\s+)?(?:(next|this)\s+)?(sun|mon|tue|wed|thu|fri|sat)[a-z]*(?:\s+(?:morning|afternoon|evening|night))?\b/i, m => {
    const want = DOW[m[2].toLowerCase()]; let d = today; while (parseU(d).getUTCDay() !== want) d = addDays(d, 1);
    if (m[1] && m[1].toLowerCase() === 'next' && d === today) d = addDays(d, 7);
    o.date = d; });
  if (!o.date) take(/\bin\s+(\d+|a|an|one|two|three)\s+(day|week)s?\b/i, m => {
    const n = { a:1, an:1, one:1, two:2, three:3 }[m[1].toLowerCase()] || +m[1]; o.date = addDays(today, n * (m[2].toLowerCase() === 'week' ? 7 : 1)); });

  // Time
  const T = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(a\\.?\\s?m\\.?|p\\.?\\s?m\\.?)?';
  take(new RegExp(`\\b(?:at|by|around)\\s+${T}(?![\\d/])|\\b(\\d{1,2})(?:[:.](\\d{2}))?\\s*(a\\.?\\s?m\\.?|p\\.?\\s?m\\.?)(?![a-z])|\\b(\\d{1,2})[:.](\\d{2})\\b`, 'i'), m => {
    if (m[1]) o.time = m[3] ? to24(m[1], m[2], m[3]) : guessHour(m[1], m[2]);
    else if (m[4]) o.time = to24(m[4], m[5], m[6]);
    else o.time = +m[7] > 12 ? to24(m[7], m[8]) : guessHour(m[7], m[8]);
  });
  if (o.time === null) take(/\b(?:at\s+|in\s+the\s+)?(morning|noon|midday|afternoon|evening|night)\b/i, m => {
    o.time = { morning:8 * 60, noon:12 * 60, midday:12 * 60, afternoon:15 * 60, evening:18 * 60, night:21 * 60 }[m[1].toLowerCase()]; });
  if (o.time !== null && o.time >= 24 * 60) o.time = null;

  // What's left is the task
  s = s.replace(/\b(?:before\s+i\s+(?:go|leave)|before\s+(?:going|leaving)|before)\s*$/i, ' ')
       .replace(/\s+(?:on|at|to|for|by|in|before|the)\s*$/i, ' ').replace(/^\s*(?:to|that)\s+/i, ' ')
       .replace(/\s+/g, ' ').trim().replace(/^[,;.\-–\s]+|[,;.\-–\s]+$/g, '');
  s = s.replace(/\s+(?:on|at|to|for|by|in|before|the)$/i, '').trim();
  o.task = s ? s[0].toUpperCase() + s.slice(1) : '';
  return o;
}

/* ---------- adding it to the timetable ---------- */
function addFromSiri(data, said, now) {
  data.places = data.places || []; data.entries = data.entries || [];
  const o = understand(said, data.places, now);
  if (!o.task) return { error: "I didn't catch what to remind you about. Try: take my laptop on Wednesday before uni." };
  const date = o.date || now.date;
  let entry = o.placeId ? data.entries.find(e => e.placeId === o.placeId && occurs(e, date)) : null;
  let where;

  if (entry) {
    // Add the task to the plan already on that day (e.g. Wednesday's Uni). For a repeating plan,
    // only that one day changes (like "this day only" in the app).
    if (entry.repeat) {
      const one = JSON.parse(JSON.stringify(entry));
      Object.assign(one, { id: uid(), date, repeat: null, skip: [], extra: [],
        done: entry.done && entry.done[date] ? { [date]: entry.done[date] } : {},
        drop: entry.drop && entry.drop[date] ? { [date]: entry.drop[date] } : {} });
      entry.extra = (entry.extra || []).filter(d => d !== date);
      entry.skip = [...new Set([...(entry.skip || []), date])];
      data.entries.push(one); entry = one;
    }
    entry.tasks = [...(entry.tasks || []), o.task];
    const start = toMin(entry.start);
    if (o.time !== null && start !== null && o.time <= start) entry.remind = start - o.time;
    else if (o.time !== null && start === null) { entry.start = hm(o.time); entry.remind = 0; }
    else if (entry.remind == null) entry.remind = start !== null ? 60 : 0;
    where = (data.places.find(p => p.id === entry.placeId) || {}).name;
  } else {
    let placeId = o.placeId;
    if (!placeId) {
      let p = data.places.find(p => /^reminders?$/i.test(p.name));
      if (!p) { p = { id: uid(), name: 'Reminders', color: '#7048e8', remind: null }; data.places.push(p); }
      placeId = p.id;
    }
    entry = { id: uid(), date, placeId, start: o.time !== null ? hm(o.time) : '', end: '', tasks: [o.task], note: 'Added with Siri',
      remind: 0, repeat: null, skip: [], extra: [], done: {}, drop: {} };
    data.entries.push(entry);
    where = o.placeId ? (data.places.find(p => p.id === placeId) || {}).name : '';
  }

  const dayTxt = sayDate(date, now.date);
  const label = `Added "${o.task}" ${where ? `to ${where} ` : ''}${dayTxt === 'today' || dayTxt === 'tomorrow' ? dayTxt : 'on ' + dayTxt}.`;
  const at = (toMin(entry.start) ?? 8 * 60) - (entry.remind || 0);
  // Nothing said about when, and today's 8am is gone: just put it on today's list
  if (!o.date && o.time === null && date === now.date && at <= now.min) {
    if (entry.note === 'Added with Siri') entry.remind = null;
    return { ok: true, say: `Added "${o.task}" to today's list${where ? ' at ' + where : ''}.`, date, task: o.task };
  }
  const past = date < now.date || (date === now.date && at <= now.min);
  const say = label + ' ' +
    (past ? "That time has already passed, so there won't be a reminder." : `I'll remind you ${dayTxt === 'today' ? '' : dayTxt + ' '}at ${fmtTime(((at % 1440) + 1440) % 1440)}.`);
  return { ok: true, say, date, task: o.task };
}

/* ---------- server ---------- */
const SB_URL = (globalThis.Deno && Deno.env.get('SUPABASE_URL')) || '';
const SB_KEY = (globalThis.Deno && (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SB_SECRET_KEY'))) || '';
async function db(path, method = 'GET', body) {
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, { method, headers:{ apikey:SB_KEY, Authorization:`Bearer ${SB_KEY}`, 'Content-Type':'application/json', Prefer:'return=minimal' }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.status === 204 || res.status === 201 ? null : res.json();
}
const cors = { 'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Headers':'authorization, apikey, content-type', 'Access-Control-Allow-Methods':'POST, OPTIONS' };
const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers:{ ...cors, 'Content-Type':'application/json' } });

async function handler(req) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers:cors });
  let body = {};
  try { body = await req.json(); } catch (_) {
    try { body = Object.fromEntries(new URLSearchParams(await req.text())); } catch (_) {}
  }
  const key = String(body.key || '').trim(), text = String(body.text || '').trim();
  if (key.length < 20 || !/^[a-z0-9]+$/i.test(key)) return reply({ say: "Your Siri key is missing. Open Timetable, tap the bell, then Siri, and copy your key into the shortcut." }, 401);
  if (!text) return reply({ say: "I didn't hear anything to add." }, 400);
  try {
    const rows = await db(`timetables?select=user_id,data&data->>siriKey=eq.${key}`);
    if (!rows || !rows.length) return reply({ say: "That Siri key isn't recognised. Open Timetable, tap the bell, then Siri, and copy your current key into the shortcut." }, 401);
    const row = rows[0], data = row.data || {};
    const out = addFromSiri(data, text, cairoNow());
    if (out.error) return reply({ say: out.error }, 400);
    const now = Date.now();
    data.updated = now;
    await db(`timetables?user_id=eq.${row.user_id}`, 'PATCH', { data, updated: now });
    return reply(out);
  } catch (e) {
    return reply({ say: "Sorry, I couldn't reach your timetable. Please try again.", error: String(e && e.message || e) }, 500);
  }
}

if (globalThis.Deno) Deno.serve(handler);
else globalThis.__siri = { understand, addFromSiri, occurs };
