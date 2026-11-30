// Termine aus iCalendar-Feeds (ICS) für das TRMNL-Display.
// ENV: ICAL_URLS – ein oder mehrere ICS-Links, kommagetrennt (webcal:// geht auch)
import ical from 'node-ical';

// rrule rechnet Wiederholungen nur bei Server-Zeitzone UTC korrekt (Netlify-Standard) – sicherheitshalber erzwingen
process.env.TZ = 'UTC';

const TZ = () => process.env.APP_TIMEZONE || 'Europe/Zurich';
const DAY = 864e5;
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MON = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'];

const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const hm = (d) => new Intl.DateTimeFormat('de-CH', { timeZone: TZ(), hour: '2-digit', minute: '2-digit' }).format(d);
const dayNum = (ds) => { const [y, m, d] = ds.split('-').map(Number); return Date.UTC(y, m - 1, d) / DAY; };
const plusDays = (ds, n) => new Date((dayNum(ds) + n) * DAY).toISOString().slice(0, 10);
const text = (v) => (v && typeof v === 'object' ? v.val : v) || '';

function dayLabel(ds, today) {
  const diff = dayNum(ds) - dayNum(today);
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Morgen';
  const [, m, d] = ds.split('-').map(Number);
  return `${WD[new Date(dayNum(ds) * DAY).getUTCDay()]}, ${d}. ${MON[m - 1]}`;
}

/** Alle Vorkommen eines Feeds im Zeitraum [today, today+days] */
function expand(data, today, days, now) {
  const last = plusDays(today, days);
  const winFrom = new Date((dayNum(today) - 1) * DAY);
  const winTo = new Date((dayNum(last) + 2) * DAY);
  const out = [];

  const add = (ev, start, end) => {
    if (!start) return;
    const allDay = ev.datetype === 'date';
    const startDay = allDay ? start.toISOString().slice(0, 10) : ymd(start);
    // ganztägiges DTEND ist exklusiv
    const endDay = end ? (allDay ? plusDays(end.toISOString().slice(0, 10), -1) : ymd(end)) : startDay;
    if (endDay < today || startDay > last) return;
    if (!allDay && end && end < now && startDay <= today && endDay <= today) return; // heute schon vorbei
    const shown = startDay < today ? today : startDay;
    out.push({
      date: shown,
      title: text(ev.summary) || '(ohne Titel)',
      location: text(ev.location),
      all_day: allDay,
      time: allDay ? 'ganztägig' : startDay < shown ? 'läuft' : hm(start),
      end: allDay || !end || endDay !== shown ? '' : hm(end),
      multi_day: endDay > startDay,
      sort: shown + (allDay || startDay < shown ? '0' : '1' + hm(start)),
    });
  };

  for (const ev of Object.values(data)) {
    if (ev.type !== 'VEVENT' || ev.status === 'CANCELLED') continue;
    if (!ev.rrule) { add(ev, ev.start, ev.end); continue; }
    const dur = ev.end && ev.start ? ev.end - ev.start : 0;
    for (const occ of ev.rrule.between(new Date(winFrom - 30 * DAY), winTo, true)) {
      const key = occ.toISOString().slice(0, 10);
      if (ev.exdate && (ev.exdate[key] || Object.values(ev.exdate).some((x) => +x === +occ))) continue;
      const ov = ev.recurrences?.[key];
      if (ov) { if (ov.status !== 'CANCELLED') add({ ...ev, ...ov }, ov.start, ov.end); continue; }
      add(ev, occ, new Date(+occ + dur));
    }
  }
  // Ausnahmen (RECURRENCE-ID), deren Datum ausserhalb der Regel verschoben wurde, sind oben bereits abgedeckt
  return out;
}

/**
 * @param {URLSearchParams} q  caldays=<Tage voraus, Std. 7>, cal=0 → aus
 */
export async function calendarData(q, now = new Date(), fetchFn = fetch) {
  const urls = (process.env.ICAL_URLS || '').split(',').map((u) => u.trim().replace(/^webcal:/i, 'https:')).filter(Boolean);
  const empty = { calendar: false, days: [], today_events: [], next_event: null, event_count: 0, cal_error: '' };
  if (!urls.length || q.get('cal') === '0') return empty;

  const days = Math.min(Math.max(parseInt(q.get('caldays') ?? '7', 10) || 0, 0), 31);
  const today = ymd(now);
  const errors = [];
  const lists = await Promise.all(urls.map(async (url, i) => {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return expand(ical.sync.parseICS(await res.text()), today, days, now);
    } catch (e) {
      errors.push(`Kalender ${i + 1}: ${e.message}`);
      return [];
    }
  }));

  const events = lists.flat().sort((a, b) => a.sort.localeCompare(b.sort));
  const byDay = [];
  for (const { sort, ...e } of events) {
    let g = byDay.at(-1);
    if (!g || g.date !== e.date) byDay.push((g = { date: e.date, label: dayLabel(e.date, today), events: [] }));
    g.events.push(e);
  }
  const todayEvents = byDay[0]?.date === today ? byDay[0].events : [];
  const flat = byDay.flatMap((d) => d.events.map((e) => ({ ...e, day: d.label })));
  return {
    calendar: true,
    days: byDay,
    today_events: todayEvents,
    next_event: flat.find((e) => !e.all_day && e.time !== 'läuft') || flat[0] || null,
    event_count: events.length,
    cal_error: errors.join('; '),
  };
}
