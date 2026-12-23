// Termine direkt per CalDAV lesen (iCloud mit app-spezifischem Passwort, funktioniert auch mit anderen CalDAV-Servern).
// ENV:
//   CALDAV_USER       Apple-ID (E-Mail)
//   CALDAV_PASSWORD   app-spezifisches Passwort (account.apple.com → App-spezifische Passwörter)
//   CALDAV_CALENDARS  optional: Kalendernamen, kommagetrennt (leer = alle Terminkalender)
//   CALDAV_URL        optional, Standard https://caldav.icloud.com/

const DEFAULT_URL = 'https://caldav.icloud.com/';
let cache = null; // Kalenderliste zwischenspeichern (1 h), solange die Function warm ist
export let skipped = []; // übersprungene Sammlungen mit Grund (für ?calendars=1)

export const caldavConfigured = () => Boolean(process.env.CALDAV_USER && process.env.CALDAV_PASSWORD);

// ---------- Minimaler XML-Leser für DAV-Multistatus ----------
const decode = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (name) => new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>)`, 'i');
const inner = (xml, name) => { const m = xml.match(tag(name)); return m ? (m[1] ?? '') : null; };
const responses = (xml) => [...xml.matchAll(/<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)].map((m) => m[1]);
const okProps = (resp) => [...resp.matchAll(/<(?:[\w-]+:)?propstat\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?propstat>/gi)]
  .map((m) => m[1]).filter((p) => /\s200\s/.test(inner(p, 'status') || '')).join('');

// ---------- HTTP ----------
async function dav(url, method, body, { depth = '0', fetchFn = fetch, trace } = {}) {
  const auth = 'Basic ' + Buffer.from(`${process.env.CALDAV_USER}:${process.env.CALDAV_PASSWORD}`).toString('base64');
  let target = url;
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetchFn(target, {
      method, body, redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { Authorization: auth, Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
    });
    if ([301, 302, 307, 308].includes(res.status) && res.headers.get('location')) { target = new URL(res.headers.get('location'), target).href; continue; }
    if (res.status === 401) throw new Error('CalDAV: Anmeldung abgelehnt – Apple-ID oder app-spezifisches Passwort prüfen');
    if (res.status !== 207 && !res.ok) throw new Error(`CalDAV HTTP ${res.status}`);
    const xml = await res.text();
    trace?.push({ method, depth, url: target, status: res.status, xml: xml.slice(0, 4000) });
    return { xml, url: target };
  }
  throw new Error('CalDAV: zu viele Weiterleitungen');
}

const PROP = (p) => `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/" xmlns:cs="http://calendarserver.org/ns/"><d:prop>${p}</d:prop></d:propfind>`;

/** Kalenderfarbe (#RRGGBB[AA]) → nächster TRMNL-Farbton */
export function hueFromHex(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex || '');
  if (!m) return 'blue';
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 0.15) return 'gray';
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (max < 0.75 && h >= 15 && h < 50) return 'orange'; // braun
  if (h >= 335 || h < 15) return 'red';
  if (h < 40) return 'orange';
  if (h < 65) return 'yellow';
  if (h < 90) return 'lime';
  if (h < 165) return 'green';
  if (h < 195) return 'cyan';
  if (h < 250) return 'blue';
  if (h < 275) return 'violet';
  if (h < 310) return 'purple';
  return 'pink';
}

/** Alle Terminkalender des Kontos: [{ name, url }] */
export async function listCalendars(fetchFn = fetch, trace, fresh = false) {
  const key = `${process.env.CALDAV_URL}|${process.env.CALDAV_USER}`;
  if (!trace && !fresh && cache?.key === key && Date.now() - cache.at < 3600e3) return cache.list;

  const base = process.env.CALDAV_URL || DEFAULT_URL;
  const a = await dav(base, 'PROPFIND', PROP('<d:current-user-principal/>'), { fetchFn, trace });
  const principalHref = inner(inner(a.xml, 'current-user-principal') || '', 'href');
  if (!principalHref) throw new Error('CalDAV: kein Benutzerkonto gefunden');
  const principal = new URL(decode(principalHref).trim(), a.url).href;

  const b = await dav(principal, 'PROPFIND', PROP('<c:calendar-home-set/>'), { fetchFn, trace });
  const homeHref = inner(inner(b.xml, 'calendar-home-set') || '', 'href');
  if (!homeHref) throw new Error('CalDAV: keine Kalender gefunden');
  const home = new URL(decode(homeHref).trim(), b.url).href;

  const c = await dav(home, 'PROPFIND', PROP('<d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><a:calendar-color/><cs:source/>'), { depth: '1', fetchFn, trace });
  const list = [];
  skipped = [];
  for (const r of responses(c.xml)) {
    const props = okProps(r);
    const type = inner(props, 'resourcetype') || '';
    const href = decode(inner(r, 'href') || '').trim();
    const name = decode(inner(props, 'displayname') || '').trim();
    const color = hueFromHex(decode(inner(props, 'calendar-color') || '').trim());
    // Abonnierte Kalender (Feiertage, Schulferien, Links): iCloud speichert nur die Quell-URL → ICS direkt laden
    if (/<(?:[\w-]+:)?subscribed\b/i.test(type)) {
      const src = decode(inner(inner(props, 'source') || '', 'href') || '').trim();
      if (src) list.push({ name: name || src, url: src.replace(/^webcal:/i, 'https:'), color, subscribed: true });
      else skipped.push({ name: name || href, reason: 'abonniert, aber ohne Quell-Link' });
      continue;
    }
    if (!/<(?:[\w-]+:)?calendar\b/i.test(type)) {
      if (name) skipped.push({ name, reason: 'kein Terminkalender' });
      continue;
    }
    const comps = inner(props, 'supported-calendar-component-set');
    if (comps !== null && comps !== '' && !/name\s*=\s*["']?VEVENT/i.test(comps)) { // Erinnerungslisten (VTODO)
      skipped.push({ name: name || href, reason: 'Erinnerungsliste' });
      continue;
    }
    list.push({ name: name || href, url: new URL(href, c.url).href, color });
  }
  if (list.length) cache = { key, at: Date.now(), list };
  return list;
}

const utc = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/**
 * Lädt die ICS-Daten aller gewählten Kalender im Zeitraum.
 * @returns {Promise<{ texts: {text: string, color: string}[], errors: string[] }>}
 */
export async function caldavTexts(from, to, fetchFn = fetch) {
  const wanted = (process.env.CALDAV_CALENDARS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const all = await listCalendars(fetchFn);
  const chosen = wanted.length ? all.filter((c) => wanted.includes(c.name.toLowerCase())) : all;
  const errors = [];
  const missing = wanted.filter((w) => !all.some((c) => c.name.toLowerCase() === w));
  if (missing.length) errors.push(`Kalender nicht gefunden: ${missing.join(', ')} (vorhanden: ${all.map((c) => c.name).join(', ')})`);

  const body = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">
    <c:time-range start="${utc(from)}" end="${utc(to)}"/>
  </c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`;

  const texts = [];
  await Promise.all(chosen.map(async (cal) => {
    try {
      if (cal.subscribed) { // öffentlicher ICS-Link, ohne Anmeldung
        const res = await fetchFn(cal.url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        texts.push({ text: await res.text(), color: cal.color });
        return;
      }
      const { xml } = await dav(cal.url, 'REPORT', body, { depth: '1', fetchFn });
      for (const r of responses(xml)) {
        const data = inner(okProps(r), 'calendar-data');
        if (data) texts.push({ text: decode(data), color: cal.color });
      }
    } catch (e) {
      errors.push(`${cal.name}: ${e.message}`);
    }
  }));
  return { texts, errors };
}
