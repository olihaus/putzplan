// Termine aus iCalendar-Feeds (ICS) für das TRMNL-Display.
// Quellen: ICAL_URLS (ICS-Links, kommagetrennt) und/oder CalDAV (iCloud, siehe caldav.mjs)
import ical from 'node-ical';
import { caldavConfigured, caldavTexts } from './caldav.mjs';
import { tone } from './trmnl.mjs';

// rrule rechnet Wiederholungen nur bei Server-Zeitzone UTC korrekt (Netlify-Standard) – sicherheitshalber erzwingen
process.env.TZ = 'UTC';

const TZ = () => process.env.APP_TIMEZONE || 'Europe/Zurich';
const DAY = 864e5;
const ICS_HUES = ['blue', 'red', 'orange', 'yellow', 'green', 'purple'];
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MON = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'];

const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const hm = (d) => new Intl.DateTimeFormat('de-CH', { timeZone: TZ(), hour: '2-digit', minute: '2-digit' }).format(d);
const dayNum = (ds) => { const [y, m, d] = ds.split('-').map(Number); return Date.UTC(y, m - 1, d) / DAY; };
const fromNum = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const plusDays = (ds, n) => fromNum(dayNum(ds) + n);
const dow = (ds) => new Date(dayNum(ds) * DAY).getUTCDay();
const text = (v) => (v && typeof v === 'object' ? v.val : v) || '';

function dayLabel(ds, today) {
  const diff = dayNum(ds) - dayNum(today);
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Morgen';
  const [, m, d] = ds.split('-').map(Number);
  return `${WD[dow(ds)]}, ${d}. ${MON[m - 1]}`;
}

/** Alle Termin-Tage eines Feeds im Bereich [first, last]; mehrtägige Termine erscheinen an jedem Tag */
function expand(data, first, last, now, color = 'blue', pal = 'bwry') {
  const winFrom = new Date((dayNum(first) - 1) * DAY);
  const winTo = new Date((dayNum(last) + 2) * DAY);
  const out = [];

  const add = (ev, start, end) => {
    if (!start) return;
    const allDay = ev.datetype === 'date';
    const startDay = allDay ? start.toISOString().slice(0, 10) : ymd(start);
    let endDay = end ? (allDay ? plusDays(end.toISOString().slice(0, 10), -1) : ymd(end)) : startDay; // DTEND exklusiv
    if (!allDay && end && endDay > startDay && hm(end) === '00:00') endDay = plusDays(endDay, -1); // endet um Mitternacht
    if (endDay < startDay) endDay = startDay;
    if (endDay < first || startDay > last) return;
    const title = text(ev.summary) || '(ohne Titel)';
    const location = text(ev.location);
    for (let n = Math.max(dayNum(startDay), dayNum(first)); n <= Math.min(dayNum(endDay), dayNum(last)); n++) {
      const date = fromNum(n);
      const isStart = date === startDay, isEnd = date === endDay;
      const timed = !allDay && isStart;
      out.push({
        date, title, location, ...tone(color, pal),
        all_day: allDay || !isStart,
        time: allDay ? 'ganztägig' : isStart ? hm(start) : 'läuft',
        short_time: timed ? hm(start) : '',
        end: !allDay && isStart && isEnd && end ? hm(end) : '',
        end_time: !allDay && end ? hm(end) : '',
        is_start: isStart, is_end: isEnd,
        multi_day: endDay > startDay,
        past: allDay ? date < ymd(now) : (isEnd && end ? end < now : date < ymd(now)),
        sort: date + (timed ? '2' + hm(start) : (endDay > startDay ? '0' + startDay : '1')) + title,
      });
    }
  };

  for (const ev of Object.values(data)) {
    if (ev.type !== 'VEVENT' || ev.status === 'CANCELLED') continue;
    if (!ev.rrule) { add(ev, ev.start, ev.end); continue; }
    let dur = ev.end && ev.start ? ev.end - ev.start : 0;
    // Folge länger als ihr Wiederholungsabstand (z. B. „Ende“ statt „Wiederholung beenden“ gesetzt) → eintägig
    const { freq, interval } = ev.rrule.options || {};
    const periodDays = ({ 0: 365, 1: 28, 2: 7, 3: 1 }[freq] ?? 1) * (interval || 1);
    if (dur >= periodDays * DAY) dur = ev.datetype === 'date' ? DAY : 0;
    for (const occ of ev.rrule.between(new Date(winFrom - 30 * DAY), winTo, true)) {
      const key = occ.toISOString().slice(0, 10);
      if (ev.exdate && (ev.exdate[key] || Object.values(ev.exdate).some((x) => +x === +occ))) continue;
      const ov = ev.recurrences?.[key];
      if (ov) { if (ov.status !== 'CANCELLED') add({ ...ev, ...ov }, ov.start, ov.end); continue; }
      add(ev, occ, new Date(+occ + dur));
    }
  }
  return out;
}

/**
 * @param {URLSearchParams} q  caldays=<Tage voraus für Listen, Std. 7>, weeks=<Wochen im Raster, Std. 2>, cal=0 → aus
 */
export async function calendarData(q, now = new Date(), fetchFn = fetch) {
  const urls = (process.env.ICAL_URLS || '').split(',').map((u) => u.trim().replace(/^webcal:/i, 'https:')).filter(Boolean);
  const days = Math.min(Math.max(parseInt(q.get('caldays') ?? '7', 10) || 0, 0), 31);
  const weekCount = Math.min(Math.max(parseInt(q.get('weeks') ?? '2', 10) || 2, 1), 6);
  const today = ymd(now);
  const gridStart = plusDays(today, -((dow(today) + 6) % 7)); // Montag dieser Woche
  const gridEnd = plusDays(gridStart, weekCount * 7 - 1);
  const first = gridStart < today ? gridStart : today;
  const listEnd = plusDays(today, days);
  const last = gridEnd > listEnd ? gridEnd : listEnd;

  const off = q.get('cal') === '0' || (!urls.length && !caldavConfigured());
  const errors = [];
  const parse = (txt, color) => { try { return expand(ical.sync.parseICS(txt), first, last, now, color, q.get('palette') || 'bwry'); } catch { return []; } };
  const icsLists = off ? [] : urls.map(async (url, i) => {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parse(await res.text(), ICS_HUES[i % ICS_HUES.length]);
    } catch (e) {
      errors.push(`Kalender ${i + 1}: ${e.message}`);
      return [];
    }
  });
  const davList = off || !caldavConfigured() ? [] : [(async () => {
    try {
      const from = new Date((dayNum(first) - 1) * DAY), to = new Date((dayNum(last) + 2) * DAY);
      const { texts, errors: errs } = await caldavTexts(from, to, fetchFn);
      errors.push(...errs);
      return texts.flatMap((t) => parse(t.text, t.color));
    } catch (e) {
      errors.push(e.message);
      return [];
    }
  })()];
  // Gesamtzeitlimit: Netlify bricht Functions nach 10 s ab – lieber ohne langsame Kalender antworten als gar nicht
  const budget = Math.max(parseInt(process.env.CAL_TIMEOUT_MS || '7000', 10) || 7000, 1000);
  const withBudget = (p, label) => new Promise((resolve) => {
    const timer = setTimeout(() => { errors.push(`${label}: Zeitlimit überschritten`); resolve([]); }, budget);
    p.then((v) => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve([]); });
  });
  const lists = await Promise.all([
    ...icsLists.map((p, i) => withBudget(p, `Kalender ${i + 1}`)),
    ...davList.map((p) => withBudget(p, 'iCloud')),
  ]);
  // Doppelte (gleicher Termin aus zwei Quellen) entfernen
  const seen = new Set();
  const events = lists.flat()
    .filter((e) => { const k = e.sort + e.title; return seen.has(k) ? false : seen.add(k); })
    .sort((a, b) => a.sort.localeCompare(b.sort)).map(({ sort, ...e }) => e);

  // Listen-Ansicht (ab heute, ohne Vergangenes)
  const byDay = [];
  for (const e of events) {
    if (e.date < today || e.date > listEnd || e.past) continue;
    let g = byDay.at(-1);
    if (!g || g.date !== e.date) byDay.push((g = { date: e.date, label: dayLabel(e.date, today), events: [] }));
    g.events.push(e);
  }
  const todayEvents = byDay[0]?.date === today ? byDay[0].events : [];
  const flat = byDay.flatMap((d) => d.events.map((e) => ({ ...e, day: d.label })));

  // Wochenraster (Mo–So), immer vollständig, auch ohne Kalender
  const weeks = [];
  for (let w = 0; w < weekCount; w++) {
    const wd = [];
    for (let i = 0; i < 7; i++) {
      const date = plusDays(gridStart, w * 7 + i);
      const [, m, d] = date.split('-').map(Number);
      const evs = events.filter((e) => e.date === date);
      wd.push({
        date, day: d, month: MON[m - 1], weekday: WD[dow(date)],
        first_of_month: d === 1, is_today: date === today, past: date < today, weekend: i >= 5,
        events: evs, count: evs.length,
      });
    }
    weeks.push({ days: wd });
  }
  const [, sm] = gridStart.split('-').map(Number), [, em] = gridEnd.split('-').map(Number);

  return {
    calendar: !off,
    days: byDay,
    today_events: todayEvents,
    next_event: flat.find((e) => !e.all_day) || flat[0] || null,
    event_count: byDay.reduce((n, d) => n + d.events.length, 0),
    weeks,
    week_count: weekCount,
    weekdays: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'],
    range_label: sm === em ? MON[sm - 1] : `${MON[sm - 1]} – ${MON[em - 1]}`,
    cal_error: errors.join('; '),
  };
}
